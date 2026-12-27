import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2, type ILocalizedString } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService, type IContextMenuMenuDelegate } from '../../../../platform/contextview/browser/contextView.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { changeAvatarLabel, pickAvatar } from '../../avatar/browser/avatarPicker.js';
import type { IBotEntry } from './bot.js';
import { IBotsViewState } from './botsViewState.js';

export interface IBotItemActionContext {
	readonly bot: IBotEntry;
	readonly parent: HTMLElement;
	readonly token: CancellationToken;
	isCurrent(): boolean;
	restoreFocus(): void;
	openBot(): void;
}

/** A Bot item command targets the row that opened its menu. */
export interface IBotItemAction {
	readonly id: string;
	readonly label: ILocalizedString;
	readonly icon: Icon;
	readonly group: string;
	readonly order: number;
	readonly menuShortcut?: string;
	readonly destructive?: boolean;
	readonly requiresAI?: boolean;
	appliesTo(bot: IBotEntry): boolean;
	enabled?(services: ServicesAccessor): boolean;
	run(services: ServicesAccessor, context: IBotItemActionContext): void | Promise<void>;
}

const actions: IBotItemAction[] = [];

export function registerBotItemAction(action: IBotItemAction): IBotItemAction {
	registerAction2(class extends Action2 {
		constructor() {
			super({
				id: action.id, title: action.label, icon: action.icon, destructive: action.destructive,
				precondition: ContextKeyExpr.has(action.id + '.enabled'),
				menu: { id: Menus.SidebarBotContext, group: action.group, order: action.order, menuShortcut: action.menuShortcut, when: ContextKeyExpr.has(action.id + '.visible') },
			});
		}
		run(_services: ServicesAccessor, target: unknown): void | Promise<void> {
			if (target instanceof BotMenuTarget) return target.run(action);
		}
	});
	actions.push(action);
	return action;
}

// The menu keeps the originating row's dispatch even if the active conversation differs.
class BotMenuTarget {
	constructor(readonly run: (action: IBotItemAction) => Promise<void>) { }
}

export function showBotItemMenu(services: ServicesAccessor, contextKeys: IContextKeyService, bot: IBotEntry,
	run: (action: IBotItemAction) => Promise<void>,
	presentation: Pick<IContextMenuMenuDelegate, 'getAnchor' | 'menuTarget' | 'onHide' | 'cancellationToken' | 'autoSelectFirstItem'>,
): void {
	const aiEnabled = !services.get(IConfigurationService).getValue<boolean>(ChatAIDisabledSettingId);
	contextKeys.bufferChangeEvents(() => {
		for (const action of actions) {
			const visible = action.appliesTo(bot);
			contextKeys.setContext(action.id + '.visible', visible);
			contextKeys.setContext(action.id + '.enabled', visible && (aiEnabled || action.requiresAI === false) && (action.enabled?.(services) ?? true));
		}
	});
	services.get(IContextMenuService).showContextMenu({
		menuId: Menus.SidebarBotContext, contextKeyService: contextKeys, menuActionOptions: { arg: new BotMenuTarget(run) },
		...presentation, iconPlacement: 'none',
	});
}

registerBotItemAction({
	id: 'sessions.bots.openItem', label: localize2('sessions.bots.openItem', 'Open Bot'), icon: Lxicon.bot,
	group: 'navigation', order: 0, requiresAI: false, appliesTo: () => true,
	run: (_services, context) => context.openBot(),
});

registerBotItemAction({
	id: 'sessions.bots.changeAvatar', label: changeAvatarLabel, icon: Lxicon.imageSimple, group: '4_manage', order: 1,
	requiresAI: false, appliesTo: () => true,
	run: async (services, { bot, parent, token, isCurrent, restoreFocus }) => {
		const bots = services.get(IBotsViewState);
		const selected = await pickAvatar(parent, token, bots.readAvatar(bot.id) ?? bot.avatar, services.getOptional(IHostService));
		if (!isCurrent()) return;
		if (selected !== undefined) bots.setAvatar(bot.id, selected);
		restoreFocus();
	},
});
