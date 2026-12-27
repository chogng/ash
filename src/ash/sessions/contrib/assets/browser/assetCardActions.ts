import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { registerLibraryCardMenu } from '../../library/browser/libraryCardWidget.js';

const commands = {
	pin: { id: 'sessions.assets.pin', title: localize2('sessions.assets.pin', 'Pin'), icon: Lxicon.pin },
	unpin: { id: 'sessions.assets.unpin', title: localize2('sessions.assets.unpin', 'Unpin'), icon: Lxicon.unpin },
	removeMember: { id: 'sessions.assets.removeMember', title: localize2('sessions.assets.removeMembers', 'Remove from collection'), icon: Lxicon.remove },
	remove: { id: 'sessions.assets.remove', title: localize2('sessions.assets.remove', 'Remove from library…'), icon: Lxicon.trash },
};

type AssetTarget = Partial<Record<keyof typeof commands, () => Promise<void>>>;

export function registerAssetCardActions(): void {
	registerLibraryCardMenu(Menus.AssetCardToolbar, Menus.AssetCardContext);
	for (const [key, group] of [['pin', '2_organize'], ['unpin', '2_organize'], ['removeMember', '4_manage'], ['remove', '4_manage']] as const) {
		const command = commands[key];
		CommandsRegistry.register(command.id, (_accessor, target) => {
			const run = (target as AssetTarget | undefined)?.[key];
			if (typeof run === 'function') return run();
		});
		MenusRegistry.appendMenuItem(Menus.AssetCardContext, {
			command, group, order: 1, when: ContextKeyExpr.has(`assetCard.${key}`),
		});
	}
}

export function bindAssetCardActions(context: IContextKeyService, target: AssetTarget): AssetTarget {
	for (const key of Object.keys(target)) context.setContext(`assetCard.${key}`, true);
	return target;
}
