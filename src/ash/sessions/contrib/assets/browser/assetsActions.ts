import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ChatContextMenuActionContext } from '../../../../workbench/contrib/chat/browser/chat.js';
import { saveChatImageToLibrary } from '../../../../workbench/contrib/chat/browser/chatImageActions.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { registerLibraryItemMenu } from '../../library/browser/libraryActions.js';
import { IAssetLibraryService } from './assetLibraryService.js';

const cardCommands = {
	saveAs: { id: 'sessions.assets.saveAs', title: localize2('sessions.assets.saveAs', 'Save as…'), icon: Lxicon.download },
	rename: { id: 'sessions.assets.rename', title: localize2('sessions.assets.rename', 'Rename…'), icon: Lxicon.edit },
	pin: { id: 'sessions.assets.pin', title: localize2('sessions.assets.pin', 'Pin'), icon: Lxicon.pin },
	unpin: { id: 'sessions.assets.unpin', title: localize2('sessions.assets.unpin', 'Unpin'), icon: Lxicon.unpin },
	removeMember: { id: 'sessions.assets.removeMember', title: localize2('sessions.assets.removeMembers', 'Remove from folder'), icon: Lxicon.remove },
	remove: { id: 'sessions.assets.remove', title: localize2('sessions.assets.remove', 'Remove from library…'), icon: Lxicon.trash },
};

const saveSelectionCommand = 'sessions.library.saveSelection';

type AssetActionTarget = Partial<Record<keyof typeof cardCommands, () => Promise<void>>>;

export function registerAssetsActions(): void {
	registerLibraryItemMenu(Menus.AssetCardToolbar, Menus.AssetCardContext);
	for (const [key, group] of [['rename', '1_edit'], ['saveAs', '1_edit'], ['pin', '2_organize'], ['unpin', '2_organize'], ['removeMember', '4_manage'], ['remove', '4_manage']] as const) {
		const command = cardCommands[key];
		CommandsRegistry.register(command.id, (_accessor, target) => {
			const run = (target as AssetActionTarget | undefined)?.[key];
			if (typeof run === 'function') return run();
		});
		MenusRegistry.appendMenuItem(Menus.AssetCardContext, {
			command, group, order: 1, when: ContextKeyExpr.has(`assetCard.${key}`),
		});
	}
}

export function registerChatAssetActions(): void {
	for (const menu of [MenuId.ChatContext, MenuId.ChatResponseSelection]) {
		MenusRegistry.appendMenuItem(menu, {
			command: { id: saveSelectionCommand, title: localize2('sessions.assets.saveSelection', 'Save to library'), icon: Lxicon.library },
			group: 'navigation', order: 4,
		});
	}

	for (const id of [saveSelectionCommand, saveChatImageToLibrary]) {
		CommandsRegistry.register(id, async (accessor, value, name) => {
			const selection = accessor.getOptional(ISessionsService)?.activePane.get()?.selection.get();
			const active = selection?.kind === 'session' ? selection.active : undefined;
			const origin = active && { sessionId: active.session.sessionId, threadId: active.threadId, title: active.session.title.get() };
			if (value instanceof ChatContextMenuActionContext && id === saveSelectionCommand) {
				await saveToLibrary(accessor, library => library.addText(value.text, undefined, origin));
			} else if (value instanceof Blob && id === saveChatImageToLibrary && typeof name === 'string') {
				await saveToLibrary(accessor, library => library.addImage(value, name, origin));
			}
		});
	}
}

export function bindAssetActions(context: IContextKeyService, target: AssetActionTarget): AssetActionTarget {
	for (const key of Object.keys(target)) context.setContext(`assetCard.${key}`, true);
	return target;
}

export async function saveToLibrary(services: ServicesAccessor, save: (library: IAssetLibraryService) => Promise<void>): Promise<void> {
	const notifications = services.get(INotificationService);
	try {
		await save(services.get(IAssetLibraryService));
		notifications.info(localize('sessions.assets.saved', 'Saved to Your library · Assets'));
	} catch (error) {
		notifications.error(String(error));
	}
}
