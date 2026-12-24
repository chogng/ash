import { getWindow } from '../../../../base/browser/dom.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun } from '../../../../base/common/observable.js';
import { extUri } from '../../../../base/common/resources.js';
import { localize, localize2 } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { MenusRegistry, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { parseArtifactKey } from '../../../../platform/artifactIntegrations/common/artifactLink.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { menuDeleteKey, Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { readArtifactSessionBindings, removeArtifactSessionBindings } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { artifactNameMaxLength, isArtifactName } from '../common/artifactWorkspace.js';
import { artifactCardId } from './artifactCatalog.js';
import { ArtifactFolders } from './artifactFolders.js';
import { IArtifactPinService } from './artifactPinService.js';
import { activeCanvasKey, activeDocsKey, activeDraftKey } from './artifactStorage.js';
import { artifactCommands, ArtifactTitleActions } from './artifactTitleActions.js';
import type { ArtifactCard } from './artifactWorkspaceRegistry.js';

const cardCommands = {
	...artifactCommands,
	duplicate: { id: 'sessions.artifacts.duplicate', title: localize2('sessions.artifacts.duplicate', 'Duplicate'), icon: Lxicon.copy },
	share: { id: 'sessions.artifacts.share', title: localize2('sessions.artifacts.share', 'Share'), icon: Lxicon.collab },
};

type CardTarget = Partial<Record<keyof typeof cardCommands, () => void | Promise<void>>>;

export function registerArtifactCardActions(): void {
	MenusRegistry.appendMenuItem(Menus.ArtifactCardToolbar, {
		submenu: Menus.ArtifactCardContext, title: localize2('sessions.artifacts.moreActions', 'More actions'),
		icon: Lxicon.toolBarMore, group: 'navigation', order: 1,
	});
	const placements = [
		['pin', 1, 'P'], ['unpin', 1, 'P'], ['rename', 2, 'R'], ['duplicate', 3],
		['copyLink', 4, 'C'], ['share', 5], ['delete', 1, menuDeleteKey],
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
		submenu: Menus.ArtifactCardMoveTo, title: localize2('sessions.artifacts.moveTo', 'Move to'),
		icon: Lxicon.redo, group: '2_organize', order: 6,
	});
}

export class ArtifactCardActions {
	private readonly shared: ArtifactTitleActions;
	readonly folders: ArtifactFolders;

	constructor(
		@IInstantiationService instantiation: IInstantiationService,
		@ICommandService private readonly commands: ICommandService,
		@IArtifactPinService private readonly pins: IArtifactPinService,
		@IDialogService private readonly dialogs: IDialogService,
		@IAccessibilityService private readonly accessibility: IAccessibilityService,
		@IEditorPart private readonly editors: IEditorPart,
		@IStorageService private readonly storage: IStorageService,
	) {
		this.shared = instantiation.createInstance(ArtifactTitleActions);
		this.folders = instantiation.createInstance(ArtifactFolders);
	}

	bind(card: ArtifactCard, trigger: HTMLElement, context: IContextKeyService, store: DisposableStore): CardTarget {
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
		if (identity || card.resource?.scheme === 'file') {
			const link = () => identity ? this.shared.link(identity) : card.resource!.toString();
			target.copyLink = () => this.shared.copyLink(link());
			target.share = () => this.share(title, link(), getWindow(trigger).navigator);
		}
		if (card.delete) target.delete = () => this.shared.delete(title, async () => {
			const resource = card.editorResource ?? card.resource;
			if (resource) {
				for (const group of this.editors.groups) {
					for (const { input } of [...group.editors]) {
						if (extUri.isEqual(input.resource, resource) && !await group.closeEditor(input)) {
							throw new Error(localize('sessions.artifacts.closeFailed', 'Close the artifact before deleting it.'));
						}
					}
				}
			}
			await card.delete?.();
			if (identity) this.pins.setPinned(identity, false);
			if (resource) {
				const removed = new Set([resource.toString()]);
				for (const binding of readArtifactSessionBindings(this.storage)) {
					if (extUri.isEqual(binding.resource, resource)) removeArtifactSessionBindings(this.storage, binding.sessionId, removed);
				}
				const activeKey = identity?.type === 'canvas' ? activeCanvasKey : identity?.type === 'sheet' || identity?.type === 'data' ? activeDraftKey(identity.type) : activeDocsKey;
				const value = identity?.type === 'canvas' ? identity.id : resource.toString();
				if (this.storage.get(activeKey, StorageScope.WORKSPACE) === value) this.storage.remove(activeKey, StorageScope.WORKSPACE);
			}
			this.folders.move(artifactCardId(card));
		});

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

	getActions(card: ArtifactCard, actions: readonly IAction[]): readonly IAction[] {
		const extra = card.contextActions?.map(action => ({
			id: action.id, label: action.label, tooltip: '', enabled: true, icon: action.icon,
			run: () => this.commands.executeCommand(action.id, ...action.args),
		})) ?? [];
		return Separator.join(extra, actions.map(action =>
			action instanceof SubmenuItemAction && action.item.submenu === Menus.ArtifactCardMoveTo
				? new SubmenuAction(action.id, action.label, this.folders.actions(artifactCardId(card)), action.icon)
				: action));
	}

	private async share(title: string, link: string, navigator: Navigator): Promise<void> {
		const message = localize('sessions.artifacts.shareTitle', 'Share “{0}”', title);
		const detail = localize('sessions.artifacts.shareDetail', 'This link opens in the original workspace. It does not grant access to the file.');
		const buttons = [{ label: artifactCommands.copyLink.title.value, run: () => this.shared.copyLink(link) }];
		if (navigator.share) buttons.unshift({
			label: cardCommands.share.title.value,
			run: async () => {
				try { await navigator.share({ title, text: link }); }
				catch (error) { if (!(error instanceof Error && error.name === 'AbortError')) throw error; }
			},
		});
		await this.dialogs.prompt({ message, detail, buttons });
	}
}
