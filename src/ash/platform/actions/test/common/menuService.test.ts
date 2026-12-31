import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CommandService } from '../../../../workbench/services/commands/common/commandService.js';
import { CommandsRegistry, ICommandService } from '../../../commands/common/commands.js';
import { ContextKeyService, IContextKeyService } from '../../../contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../contextkey/common/contextkey.js';
import { getSingletonServiceDescriptors } from '../../../instantiation/common/extensions.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../storage/common/storage.js';
import '../../common/actions.contribution.js';
import {
	Action2, getMenuActionGroupTitle, type IMenuChangeEvent, IMenuService, isIMenuItem,
	MenuId, MenuItemAction, MenuRegistry, registerAction2, SubmenuItemAction,
} from '../../common/actions.js';
import { getEnabledMenuItems, MenuService } from '../../common/menuService.js';

suite('Menu service', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('explicit palette conditions cover the primary and alternate commands until disposed', () => {
		using context = new ContextKeyService();
		const command = { id: 'test.palette.primary', title: 'Primary' };
		const alt = { id: 'test.palette.alt', title: 'Alternate' };
		using first = MenuRegistry.addCommand(command);
		using second = MenuRegistry.addCommand(alt);
		const ids = () => getEnabledMenuItems(MenuId.CommandPalette, context)
			.filter(item => item.command === command || item.command === alt)
			.map(item => item.command.id);
		assert.deepEqual(ids(), [alt.id, command.id]);
		using placement = MenuRegistry.appendMenuItem(MenuId.CommandPalette, { command, alt, when: ContextKeyExpr.has('showPrimary') });
		assert.deepEqual(ids(), []);
		context.setContext('showPrimary', true);
		assert.deepEqual(ids(), [command.id]);
		placement.dispose();
		assert.deepEqual(ids(), [alt.id, command.id]);
		MenuRegistry.getCommands().clear();
		assert.equal(MenuRegistry.getCommand(command.id), command);
		first.dispose();
		assert.deepEqual(ids(), [alt.id]);
	});

	test('overriding the placement precondition leaves the command and palette conditions intact', async () => {
		using services = new InstantiationService();
		using commands = new CommandService(services);
		using context = new ContextKeyService();
		const menu = MenuId.for('test.placement');
		const id = 'test.placement.primary';
		const precondition = ContextKeyExpr.has('ready');
		const alt = { id: 'test.placement.alt', title: 'Alt' };
		using alternate = CommandsRegistry.register(alt.id, (_accessor, ...args) => args);
		using action = registerAction2(class extends Action2 {
			constructor() {
				super({ id, title: 'Primary', precondition, f1: true, menu: { id: menu, precondition: null, alt } });
			}
			override run(): void { }
		});
		assert.equal(MenuRegistry.getCommand(id)?.precondition, precondition);
		const enabled = () => getEnabledMenuItems(MenuId.CommandPalette, context).filter(item => item.command.id === id);
		assert.equal(enabled().length, 0);
		const menus = new MenuService(commands, context);
		const primary = menus.getMenuActions(menu, context, { arg: 0, shouldForwardArgs: true })[0][1][0];
		assert.ok(primary instanceof MenuItemAction && primary.enabled);
		assert.equal(primary.alt?.item, alt);
		assert.deepEqual(await primary.alt?.run(42), [0, 42]);
		context.setContext('ready', true);
		assert.equal(enabled().length, 1);
		action.dispose();
		assert.equal(MenuRegistry.getCommand(id), undefined);
		assert.equal(enabled().length, 0);
	});

	test('group titles follow the latest registration and stay local to the containing menu', () => {
		using services = new InstantiationService();
		using commands = new CommandService(services);
		using context = new ContextKeyService();
		const root = MenuId.for('test.group.root');
		const submenu = MenuId.for('test.group.child');
		const command = { id: 'test.group.command', title: 'Run' };
		using items = MenuRegistry.appendMenuItems([
			{ id: root, item: { command, alt: command, group: 'tools' } },
			{ id: root, item: { submenu, title: 'More', group: 'tools', toggled: ContextKeyExpr.has('chosen') } },
			{ id: submenu, item: { command, group: 'tools' } },
		]);
		using menu = new MenuService(commands, context).createMenu(root);
		const changes: IMenuChangeEvent[] = [];
		using listener = menu.onDidChange(event => changes.push(event));
		using first = MenuRegistry.appendMenuGroup(root, { group: 'tools', title: 'Tools' });
		using second = MenuRegistry.appendMenuGroup(root, { group: 'tools', title: 'Other' });
		const actions = () => menu.getActions()[0][1];
		assert.deepEqual(actions().map(getMenuActionGroupTitle), ['Other', 'Other']);
		second.dispose();
		assert.equal(changes.length, 3);
		assert.equal(actions()[0].checked, false);
		context.setContext('chosen', true);
		assert.equal(changes.at(-1)?.isToggleChange, true);
		const [child, primary] = actions();
		assert.ok(child instanceof SubmenuItemAction && child.checked);
		assert.ok(primary instanceof MenuItemAction && primary.alt);
		assert.equal(getMenuActionGroupTitle(child), 'Tools');
		assert.equal(getMenuActionGroupTitle(primary.alt), 'Tools');
		assert.equal(getMenuActionGroupTitle(child.actions[0]), undefined);
	});

	test('submenus are observed on request and delayed events merge all affected flags', () => {
		using services = new InstantiationService();
		using commands = new CommandService(services);
		using context = new ContextKeyService();
		const root = MenuId.for('test.events.root');
		const submenu = MenuId.for('test.events.child');
		using items = MenuRegistry.appendMenuItems([
			{ id: root, item: { submenu, title: 'Submenu', when: ContextKeyExpr.has('visible') } },
			{ id: submenu, item: { command: { id: 'test.events.child', title: 'Run', precondition: ContextKeyExpr.has('ready'), toggled: ContextKeyExpr.has('checked') } } },
		]);
		const menus = new MenuService(commands, context);
		assert.deepEqual(menus.getMenuContexts(root), new Set(['visible']));
		assert.deepEqual(menus.getMenuContexts(submenu), new Set(['ready', 'checked']));
		using shallow = menus.createMenu(root, context);
		using deep = menus.createMenu(root, context, { emitEventsForSubmenuChanges: true, eventDebounceDelay: 1000 });
		const immediate: IMenuChangeEvent[] = [];
		const delayed: IMenuChangeEvent[] = [];
		using a = shallow.onDidChange(event => immediate.push(event));
		using b = deep.onDidChange(event => delayed.push(event));
		context.setContext('visible', true);
		context.setContext('ready', true);
		context.setContext('checked', true);
		assert.equal(immediate.length, 1);
		assert.equal(delayed.length, 0);
		assert.equal(deep.flushChanges(), true);
		assert.equal(delayed.length, 1);
		assert.deepEqual(delayed[0], { menu: deep, isStructuralChange: true, isEnablementChange: true, isToggleChange: true });
		context.setContext('visible', false);
		b.dispose();
		assert.equal(deep.flushChanges(), false);
	});

	test('the registered menu service uses profile storage and Reset All Menus only clears menu preferences', async () => {
		const entry = getSingletonServiceDescriptors().find(([id]) => id === IMenuService)!;
		assert.ok(entry[1].supportsDelayedInstantiation);
		using services = new InstantiationService(new ServiceCollection(entry));
		using commands = new CommandService(services);
		using context = new ContextKeyService();
		using storage = new InMemoryStorageService();
		services.registerInstance(ICommandService, commands);
		services.registerInstance(IContextKeyService, context);
		assert.throws(() => services.get(IMenuService), /storageService/);
		services.registerInstance(IStorageService, storage);
		const menus = services.get(IMenuService);
		const id = MenuId.for('test.reset');
		using item = MenuRegistry.appendMenuItem(id, { command: { id: 'test.reset.item', title: 'Run' } });
		storage.store('other', true, StorageScope.PROFILE, StorageTarget.USER);
		storage.store('workbench.menu.hidden.test.reset', '["test.reset.item"]', StorageScope.PROFILE, StorageTarget.USER);
		const action = menus.getMenuActions(id, context)[0][1][0];
		assert.ok(action instanceof MenuItemAction && action.hideActions?.isHidden);
		assert.ok(MenuRegistry.getMenuItems(MenuId.CommandPalette).some(entry => isIMenuItem(entry) && entry.command.id === 'menu.resetHiddenStates'));
		await commands.executeCommand('menu.resetHiddenStates');
		const { toggle, hide } = action.hideActions;
		assert.equal(toggle.checked, true);
		hide.run();
		assert.equal(toggle.checked, false);
		toggle.run();
		assert.equal(action.hideActions.isHidden, false);
		assert.deepEqual(storage.keys(StorageScope.PROFILE, StorageTarget.USER), ['other']);
	});
});
