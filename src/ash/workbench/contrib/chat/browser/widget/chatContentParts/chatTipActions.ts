import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { Action2, MenuId, MenusRegistry, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, RawContextKey } from '../../../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { localize2 } from '../../../../../../nls.js';
import { IsSessionsWindowContext } from '../../../../../common/contextkeys.js';
import { ChatConfiguration } from '../../../common/constants.js';

export const multipleChatTips = new RawContextKey<boolean>('multipleChatTips', false);

/** Menu commands stay registered when the tip widget is replaced during development. */
export class ChatTipActionContext {
	constructor(
		readonly dismiss: () => void,
		readonly navigate: ((direction: -1 | 1) => void) | undefined,
		readonly isDisposed: () => boolean,
	) { }
}

for (const [order, direction, id, title, icon, largeIcon] of [
	[1, -1, 'workbench.action.chat.previousTip', () => localize2('chat.tip.previous', 'Previous tip'), Lxicon.chevronLeft, Lxicon.chevronLeftLarge],
	[2, 1, 'workbench.action.chat.nextTip', () => localize2('chat.tip.next', 'Next tip'), Lxicon.chevronRight, Lxicon.chevronRightLarge],
	[3, undefined, 'workbench.action.chat.dismissTipToolbar', () => localize2('chat.tip.dismiss', 'Dismiss tip'), Lxicon.close, Lxicon.closeLarge],
] as const) {
	registerAction2(class extends Action2 {
		constructor() {
			super({ id, get title() { return title(); }, icon });
		}

		override run(_accessor: ServicesAccessor, target: unknown): void {
			if (!(target instanceof ChatTipActionContext) || target.isDisposed()) return;
			if (direction === undefined) target.dismiss();
			else target.navigate?.(direction);
		}
	});
	for (const [windowContext, drawing] of [
		[IsSessionsWindowContext.isEqualTo(true), largeIcon],
		[ContextKeyExpr.not(IsSessionsWindowContext.key), icon],
	] as const) {
		MenusRegistry.appendMenuItem(MenuId.ChatTipToolbar, {
			command: { id, get title() { return title(); }, icon: drawing },
			group: 'navigation', order,
			when: ContextKeyExpr.and(windowContext, direction === undefined ? undefined : multipleChatTips.isEqualTo(true)),
		});
	}
}
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.dismissTip',
			get title() { return localize2('chat.tip.dismissCurrent', 'Dismiss This Tip'); },
			menu: { id: MenuId.ChatTipContext, group: 'navigation', order: 1 },
		});
	}

	override run(_accessor: ServicesAccessor, target: unknown): void {
		if (target instanceof ChatTipActionContext && !target.isDisposed()) target.dismiss();
	}
});
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.disableTips',
			get title() { return localize2('chat.tip.disableAll', 'Disable All Tips'); },
			menu: { id: MenuId.ChatTipContext, group: 'navigation', order: 2 },
		});
	}

	override run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IConfigurationService).updateValue(ChatConfiguration.TipsEnabled, false);
	}
});
