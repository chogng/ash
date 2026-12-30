import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { SubmenuAction, type IAction } from '../../../base/common/actions.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import { Event } from '../../../base/common/event.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { localize, resetNlsResolver, setNlsMessages } from '../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { IMenuService } from '../../../platform/actions/common/actions.js';
import { MenuService } from '../../../platform/actions/common/menuService.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { transformContextMenuDelegate } from '../../../platform/contextview/browser/contextMenuService.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import { productLanguagePackCatalogs } from '../../../workbench/services/localization/common/localizationCatalogs.js';
import { SessionsAccountMenu } from '../../contrib/accounts/browser/sessionsAccountMenu.js';
import { OpenSettingsCommandId } from '../../../workbench/contrib/preferences/common/preferences.js';
import { OPEN_ASH_WINDOW_COMMAND_ID, OPEN_SESSIONS_KEYBOARD_SHORTCUTS_COMMAND_ID } from '../../common/sessionCommands.js';
import '../../browser/parts/activitybar/activityBarPart.js';

for (const locale of ['en', 'zh-CN']) test(`Sessions account menu opens settings, API keys, IDE and Help > Shortcuts (${locale})`, async () => {
	setNlsMessages(locale, productLanguagePackCatalogs.find(catalog => catalog.locale === locale)!.bundles);
	const browser = new JSDOM('<!doctype html><button></button>');
	try {
		using resources = new DisposableStore();
		const services = resources.add(new InstantiationService());
		const commands = resources.add(new CommandService(services));
		services.registerInstance(ICommandService, commands);
		const contextKeys = resources.add(new ContextKeyService());
		services.registerInstance(IContextKeyService, contextKeys);
		const menus = new MenuService(commands, contextKeys);
		services.registerInstance(IMenuService, menus);
		const invoked: string[] = [];
		const expectedCommands = [OpenSettingsCommandId, 'sessions.manage.api-keys', OPEN_ASH_WINDOW_COMMAND_ID, OPEN_SESSIONS_KEYBOARD_SHORTCUTS_COMMAND_ID];
		for (const id of expectedCommands) {
			resources.add(CommandsRegistry.register(id, () => { invoked.push(id); }));
		}
		const anchor = browser.window.document.querySelector('button')!;
		let actions: readonly IAction[] = [];
		let hide: (() => void) | undefined;
		services.registerInstance(IContextMenuService, {
			_serviceBrand: undefined,
			contextMenuStyle: 'custom',
			onDidShowContextMenu: Event.None,
			onDidHideContextMenu: Event.None,
			showContextMenu(delegate) {
				assert.equal(delegate.getAnchor(), anchor);
				assert.equal(delegate.getMenuClassName?.(), 'ash-sessions-account-menu');
				actions = transformContextMenuDelegate(delegate, menus, contextKeys).getActions();
				hide = () => delegate.onHide?.(false);
			},
			hideContextMenu() { },
		});
		const menu = services.createInstance(SessionsAccountMenu);
		resources.add(menu.bind(anchor));
		anchor.click();
		assert.deepEqual(actions.map(action => action.label), locale === 'zh-CN'
			? ['设置', 'API 密钥', '打开 IDE', '帮助']
			: ['Settings', 'API Keys', 'Open IDE', 'Help']);
		assert.ok(actions.every(action => action.enabled));
		assert.equal(actions[1].icon, Lxicon.key);
		const help = actions.at(-1);
		assert.ok(help instanceof SubmenuAction);
		assert.equal(help.icon, Lxicon.question);
		assert.deepEqual(help.actions.map(action => action.label), [locale === 'zh-CN' ? '快捷键' : 'Shortcuts']);
		assert.equal(help.actions[0].icon, Lxicon.recordKeys);
		assert.match(localize('sessions.activity.help', ''), locale === 'zh-CN' ? /保留 Agent 窗口及其中未发送的草稿/u : /keeping the Agents window and its unsent drafts open/u);
		assert.match(localize('sessions.activity.help', ''), locale === 'zh-CN' ? /关闭最后一个标签页会收起侧面板/u : /Closing the last tab closes the side panel/u);
		assert.equal(anchor.getAttribute('aria-expanded'), 'true');
		for (const action of [...actions.slice(0, -1), ...help.actions]) { await action.run(); }
		assert.deepEqual(invoked, expectedCommands);
		hide?.();
		assert.equal(anchor.getAttribute('aria-expanded'), 'false');
	} finally {
		browser.window.close();
		resetNlsResolver();
	}
});
