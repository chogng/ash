import { localize2, resetNlsResolver, setNlsMessages } from '../../../../nls.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import {
	Keybinding,
	logicalKey,
	resolveKeybinding,
} from '../../../../base/common/keybindings.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { operatingSystem, OperatingSystem } from '../../../../base/common/platform.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import {
	Action2,
	joinContextMenuGroups,
	MenuId,
	MenuItemAction,
	MenuRegistry,
	registerAction2,
	SubmenuItemAction,
} from '../../../../platform/actions/common/actions.js';
import {
	MenuService,
} from '../../../../platform/actions/common/menuService.js';
import {
	CommandsRegistry,
} from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../contextkey/browser/contextKeyService.js';
import { createServiceIdentifier, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import {
	KeybindingResolver,
} from '../../../../platform/keybinding/common/keybindingResolver.js';
import {
	KeybindingRuleKind,
	KeybindingWeight,
	KeybindingsRegistry,
} from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import {
	CommandService,
} from '../../../../workbench/services/commands/common/commandService.js';


test('context menus merge dynamic and contributed groups before inserting separators', () => {
	const action = (id: string) => ({ id, label: id, tooltip: '', enabled: true, run() { } });
	const actions = joinContextMenuGroups([
		['', [action('last')]], ['4_manage', [action('delete')]], ['2_organize', [action('pin')]],
		['navigation', [action('open')]], ['2_organize', [action('move')]], ['3_copy', []],
	]);
	assert.deepEqual(actions.map(action => action.id), [
		'open', 'ash.actions.separator', 'pin', 'move', 'ash.actions.separator', 'delete', 'ash.actions.separator', 'last',
	]);
});

test('registerAction2 connects command execution and menu placement', async () => {
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.actions.registration');
	const serviceId = createServiceIdentifier<{ readonly _serviceBrand: undefined; readonly value: string; }>('testValue');

	class RegisteredAction extends Action2 {
		constructor() {
			super({
				id: 'test.actions.registered',
				title: 'Registered action',
				menu: {
					id: menuId,
					group: 'navigation',
					order: 10,
					menuShortcut: 'R',
				},
				keybinding: {
					primary: Keybinding.single(logicalKey('r', {
						ctrlKey: true,
					})),
				},
				f1: true,
			});
		}

		override run(
			accessor: ServicesAccessor,
			...args: readonly unknown[]
		): string {
			return `${accessor.get(serviceId).value}:${String(args[0])}`;
		}
	}

	registrations.add(registerAction2(RegisteredAction));
	assert.equal(CommandsRegistry.getCommands().get('test.actions.registered')?.metadata?.title, 'Registered action');
	const services = new InstantiationService();
	services.registerInstance(serviceId, { _serviceBrand: undefined, value: 'service' });
	const commands = new CommandService(services);
	const contexts = registrations.add(new ContextKeyService());
	const menus = new MenuService(commands, contexts);
	assert.ok(new KeybindingResolver({
		registry: KeybindingsRegistry,
		resolveKeybinding: (keybinding) =>
			resolveKeybinding(keybinding, OperatingSystem.Windows),
	}).lookupKeybinding('test.actions.registered', contexts));

	const groups = menus.getMenuActions(menuId, contexts, {
		shouldForwardArgs: true,
	});
	assert.equal(groups.length, 1);
	assert.equal(groups[0][0], 'navigation');
	assert.equal(groups[0][1][0].label, 'Registered action');
	assert.equal(groups[0][1][0].menuShortcut, 'R');
	assert.equal(await groups[0][1][0].run('argument'), 'service:argument');

	const paletteAction = menus.getMenuActions(MenuId.CommandPalette)
		.flatMap(([, actions]) => actions)
		.find(action => action.id === 'test.actions.registered');
	assert.ok(paletteAction);
	assert.equal(paletteAction.menuShortcut, undefined);
});

test('registerAction2 publishes all menu placements as one change', () => {
	using registrations = new DisposableStore();
	const rootMenu = new MenuId('test.actions.batch.root');
	const firstMenu = new MenuId('test.actions.batch.first');
	const secondMenu = new MenuId('test.actions.batch.second');
	for (const [title, submenu] of [['First', firstMenu], ['Second', secondMenu]] as const) {
		registrations.add(MenuRegistry.appendMenuItem(rootMenu, { title, submenu }));
	}
	const contexts = registrations.add(new ContextKeyService());
	const commands = new CommandService(new InstantiationService());
	const menu = registrations.add(new MenuService(commands, contexts).createMenu(rootMenu, contexts, { emitEventsForSubmenuChanges: true }));
	const snapshots: string[][] = [];
	const changedMenus: boolean[][] = [];
	registrations.add(menu.onDidChange(() => {
		snapshots.push(menu.getActions().flatMap(([, actions]) => actions.map(action => action.label)));
	}));
	registrations.add(MenuRegistry.onDidChangeMenu(event => {
		if (event.has(firstMenu) || event.has(secondMenu)) {
			changedMenus.push([event.has(firstMenu), event.has(secondMenu), event.has(MenuId.CommandPalette)]);
		}
	}));

	const action = registrations.add(registerAction2(class BatchAction extends Action2 {
		constructor() {
			super({
				id: 'test.actions.batch.command',
				title: 'Batch action',
				menu: [{ id: firstMenu }, { id: secondMenu }],
				f1: true,
			});
		}

		override run(): void { }
	}));
	assert.deepEqual(snapshots, [['First', 'Second']]);
	assert.deepEqual(changedMenus, [[true, true, true]]);
	assert.deepEqual(menu.getActions().flatMap(([, actions]) => actions.map(action => action.label)), ['First', 'Second']);

	action.dispose();
	assert.deepEqual(snapshots, [['First', 'Second'], []]);
	assert.deepEqual(changedMenus, [[true, true, true], [true, true, true]]);
});

test('menu registration disposes its own placement when an item is reused', () => {
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.actions.reused-item');
	const shared = { command: { id: 'test.actions.shared', title: 'Shared' } };
	const middle = { command: { id: 'test.actions.middle', title: 'Middle' } };
	const first = registrations.add(MenuRegistry.appendMenuItem(menuId, shared));
	registrations.add(MenuRegistry.appendMenuItem(menuId, middle));
	const last = registrations.add(MenuRegistry.appendMenuItem(menuId, shared));

	assert.deepEqual(MenuRegistry.getMenuItems(menuId), [shared, middle, shared]);
	last.dispose();
	assert.deepEqual(MenuRegistry.getMenuItems(menuId), [shared, middle]);
	first.dispose();
	assert.deepEqual(MenuRegistry.getMenuItems(menuId), [middle]);
});

test('registerAction2 accepts independently conditioned keybinding contributions', () => {
	const commandId = 'test.actions.multiple-keybindings';
	using registration = registerAction2(class MultipleKeybindingsAction extends Action2 {
		constructor() {
			super({
				id: commandId,
				title: 'Multiple keybindings',
				keybinding: [
					{
						primary: Keybinding.single(logicalKey('m', { ctrlKey: true })),
						when: ContextKeyExpr.has('test.firstBinding'),
						args: ['first'],
					},
					{
						primary: Keybinding.single(logicalKey('m', { altKey: true })),
						when: ContextKeyExpr.has('test.secondBinding'),
						args: ['second'],
					},
				],
			});
		}

		override run(): void { }
	});

	const rules = KeybindingsRegistry.getKeybindings().flatMap((rule) => rule.kind === KeybindingRuleKind.Command && rule.command === commandId ? [rule] : []);
	assert.equal(rules.length, 2);
	assert.deepEqual(rules.map((rule) => rule.args), [['first'], ['second']]);
	assert.deepEqual(rules.map((rule) => [...(rule.when?.keys() ?? [])]), [['test.firstBinding'], ['test.secondBinding']]);
});

test('registerAction2 routes VS Code numeric keybindings through the canonical registry', () => {
	const commandId = 'test.actions.numeric-keybinding';
	using registration = registerAction2(class NumericKeybindingAction extends Action2 {
		constructor() {
			super({
				id: commandId,
				title: 'Numeric keybinding',
				keybinding: {
					primary: KeyMod.CtrlCmd | KeyCode.KeyM,
					weight: KeybindingWeight.EditorContrib,
				},
			});
		}

		override run(): void { }
	});

	const rule = KeybindingsRegistry.getKeybindings().find(candidate => candidate.kind === KeybindingRuleKind.Command && candidate.command === commandId);
	assert.ok(rule);
	const resolved = resolveKeybinding(rule.keybinding, operatingSystem).chords[0];
	assert.deepEqual({ key: resolved.key, ctrlKey: resolved.ctrlKey, shiftKey: resolved.shiftKey, altKey: resolved.altKey, metaKey: resolved.metaKey }, {
		key: 'm',
		ctrlKey: operatingSystem !== OperatingSystem.Macintosh,
		shiftKey: false,
		altKey: false,
		metaKey: operatingSystem === OperatingSystem.Macintosh,
	});
	assert.equal(rule.priority, KeybindingWeight.EditorContrib);
});

test('registerAction2 preserves commands and secondary shortcuts when zero disables a binding', async () => {
	const commandId = 'test.actions.disabled-primary';
	using registration = registerAction2(class extends Action2 {
		constructor() {
			super({
				id: commandId,
				title: 'Disabled primary binding',
				keybinding: [
					{ primary: 0 },
					{
						primary: KeyCode.KeyM,
						mac: { primary: 0 }, win: { primary: 0 }, linux: { primary: 0 },
						secondary: [0, KeyCode.KeyK],
					},
				],
			});
		}
		override run(): string { return 'command remains available'; }
	});
	const rules = KeybindingsRegistry.getKeybindings().filter(rule => rule.kind === KeybindingRuleKind.Command && rule.command === commandId);
	assert.equal(rules.length, 1);
	assert.equal(resolveKeybinding(rules[0]!.keybinding, operatingSystem).chords[0].key, 'k');
	using services = new InstantiationService();
	assert.equal(await services.invokeFunction(accessor => CommandsRegistry.getCommand(commandId)!(accessor)), 'command remains available');
	registration.dispose();
	assert.equal(CommandsRegistry.getCommand(commandId), undefined);
	assert.equal(KeybindingsRegistry.getKeybindings().some(rule => rule.kind === KeybindingRuleKind.Command && rule.command === commandId), false);
});

test('menu actions react to visibility, enablement, and toggle context', () => {
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.actions.context');
	const commandId = 'test.actions.contextual';

	registrations.add(CommandsRegistry.register(commandId, () => undefined));
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		command: {
			id: commandId,
			title: 'Contextual action',
			precondition: ContextKeyExpr.has('test.ready'),
			toggled: ContextKeyExpr.has('test.active'),
		},
		when: ContextKeyExpr.has('test.visible'),
	}));

	const services = new InstantiationService();
	const commands = new CommandService(services);
	const contexts = registrations.add(new ContextKeyService());
	const menus = new MenuService(commands, contexts);
	const menu = registrations.add(menus.createMenu(menuId));
	const changes: Array<{
		readonly isStructuralChange: boolean;
		readonly isEnablementChange: boolean;
		readonly isToggleChange: boolean;
	}> = [];
	registrations.add(menu.onDidChange((event) => {
		assert.equal(event.menu, menu);
		changes.push({ isStructuralChange: event.isStructuralChange, isEnablementChange: event.isEnablementChange, isToggleChange: event.isToggleChange });
	}));

	assert.deepEqual(menu.getActions(), []);

	contexts.setContext('test.visible', true);
	let action = menu.getActions()[0][1][0];
	assert.equal(action.enabled, false);
	assert.equal(action.checked, false);

	contexts.setContext('test.ready', true);
	contexts.setContext('test.active', true);
	action = menu.getActions()[0][1][0];
	assert.equal(action.enabled, true);
	assert.equal(action.checked, true);
	assert.deepEqual(changes, [
		{
			isStructuralChange: true,
			isEnablementChange: false,
			isToggleChange: false,
		},
		{
			isStructuralChange: false,
			isEnablementChange: true,
			isToggleChange: false,
		},
		{
			isStructuralChange: false,
			isEnablementChange: false,
			isToggleChange: true,
		},
	]);

	contexts.setContext('test.unrelated', true);
	assert.equal(changes.length, 3);
});

test('menu actions react to alternate enablement and toggle context', () => {
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.actions.alternate-context');
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		command: { id: 'test.actions.primary', title: 'Primary' },
		alt: {
			id: 'test.actions.alternate',
			title: 'Alternate',
			precondition: ContextKeyExpr.has('test.alternateReady'),
			toggled: ContextKeyExpr.has('test.alternateActive'),
		},
	}));
	const contexts = registrations.add(new ContextKeyService());
	const menu = registrations.add(new MenuService(new CommandService(new InstantiationService()), contexts).createMenu(menuId));
	const changes: Array<[boolean, boolean, boolean]> = [];
	registrations.add(menu.onDidChange(event => {
		changes.push([event.isStructuralChange, event.isEnablementChange, event.isToggleChange]);
	}));
	const action = () => {
		const candidate = menu.getActions()[0][1][0];
		assert.ok(candidate instanceof MenuItemAction);
		assert.ok(candidate.alt);
		return candidate.alt;
	};

	assert.deepEqual([action().enabled, action().checked], [false, false]);
	contexts.setContext('test.alternateReady', true);
	contexts.setContext('test.alternateActive', true);
	assert.deepEqual(changes, [[false, true, false], [false, false, true]]);
	assert.deepEqual([action().enabled, action().checked], [true, true]);
});

test('menus can resolve actions against a caller-owned context scope', () => {
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.actions.scoped-menu');
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		command: { id: 'test.actions.scoped-command', title: 'Scoped command' },
		when: ContextKeyExpr.has('test.scopeVisible'),
	}));
	registrations.add(CommandsRegistry.register('test.actions.scoped-command', () => undefined));
	using rootContexts = new ContextKeyService();
	using scopedContexts = new ContextKeyService();
	scopedContexts.setContext('test.scopeVisible', true);
	const menus = new MenuService(new CommandService(new InstantiationService()), rootContexts);

	assert.deepEqual(menus.getMenuActions(menuId), []);
	assert.equal(menus.getMenuActions(menuId, scopedContexts)[0]?.[1].length, 1);
	using menu = menus.createMenu(menuId, scopedContexts);
	assert.equal(menu.getActions()[0]?.[1].length, 1);
});

test('history menus ignore sibling row creation and disposal while reacting to inherited context', () => {
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.actions.history-row-isolation');
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		command: { id: 'test.history.row', title: 'History action', precondition: ContextKeyExpr.not('scmHistoryBusy') },
		when: ContextKeyExpr.equals('scmHistoryProviderId', 'git'),
	}));
	using root = new ContextKeyService();
	using row = root.createScoped({ getRootNode: () => ({}) } as HTMLElement);
	row.setContext('scmHistoryProviderId', 'git');
	using services = new InstantiationService();
	using commands = new CommandService(services);
	using menu = new MenuService(commands, root).createMenu(menuId, row);
	let changes = 0;
	using listener = menu.onDidChange(() => changes++);
	assert.equal(menu.getActions()[0][1][0].enabled, true);
	for (let index = 0; index < 150; index++) {
		using sibling = root.createScoped({ getRootNode: () => ({}) } as HTMLElement);
		sibling.setContext('scmHistoryProviderId', 'git');
	}
	assert.equal(changes, 0, 'Scrolling other rows must leave this menu intact.');
	root.setContext('scmHistoryBusy', true);
	assert.equal(changes, 1);
	assert.equal(menu.getActions()[0][1][0].enabled, false);
	row.setContext('scmHistoryProviderId', 'other');
	assert.equal(changes, 2);
	assert.deepEqual(menu.getActions(), []);
});

test('menu change events include context keys used by nested submenus', () => {
	using registrations = new DisposableStore();
	const rootMenu = new MenuId('test.actions.nested-root');
	const childMenu = new MenuId('test.actions.nested-child');

	registrations.add(MenuRegistry.appendMenuItem(rootMenu, {
		title: 'Nested',
		submenu: childMenu,
	}));
	registrations.add(MenuRegistry.appendMenuItem(childMenu, {
		command: {
			id: 'test.actions.nested-command',
			title: 'Nested command',
		},
		when: ContextKeyExpr.has('test.nested-visible'),
	}));

	const commands = new CommandService(new InstantiationService());
	const contexts = registrations.add(new ContextKeyService());
	const menu = registrations.add(new MenuService(commands, contexts).createMenu(rootMenu, contexts, { emitEventsForSubmenuChanges: true }));
	let changes = 0;
	registrations.add(menu.onDidChange(() => {
		changes += 1;
	}));

	contexts.setContext('test.nested-visible', true);
	assert.equal(changes, 1);
});

test('menu service sorts groups and resolves submenus', () => {
	using registrations = new DisposableStore();
	const rootMenu = new MenuId('test.actions.root');
	const childMenu = new MenuId('test.actions.child');
	const commandIds = [
		'test.actions.navigation',
		'test.actions.first',
		'test.actions.second',
	] as const;

	for (const commandId of commandIds) {
		registrations.add(CommandsRegistry.register(commandId, () => undefined));
	}

	registrations.add(MenuRegistry.appendMenuItem(rootMenu, {
		command: {
			id: commandIds[1],
			title: 'First',
		},
		group: 'primary',
		order: 1,
	}));
	registrations.add(MenuRegistry.appendMenuItem(rootMenu, {
		command: {
			id: commandIds[0],
			title: 'Navigation',
		},
		group: 'navigation',
		order: 100,
	}));
	registrations.add(MenuRegistry.appendMenuItem(childMenu, {
		command: {
			id: commandIds[2],
			title: 'Second',
		},
	}));
	registrations.add(MenuRegistry.appendMenuItem(rootMenu, {
		title: 'More',
		submenu: childMenu,
		group: 'primary',
		order: 2,
	}));

	const commands = new CommandService(new InstantiationService());
	const contexts = registrations.add(new ContextKeyService());
	const groups = new MenuService(commands, contexts)
		.getMenuActions(rootMenu);

	assert.deepEqual(groups.map(([group]) => group), [
		'navigation',
		'primary',
	]);
	assert.equal(groups[1][1][0].label, 'First');
	assert.ok(groups[1][1][1] instanceof SubmenuItemAction);
	assert.equal(
		(groups[1][1][1] as SubmenuItemAction).actions[0].label,
		'Second',
	);
});

test('menu service does not read titles of actions hidden by context', () => {
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.actions.hidden-title');
	let hiddenTitleReads = 0;
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		command: {
			id: 'test.actions.hidden',
			get title() {
				hiddenTitleReads += 1;
				return 'Hidden';
			},
		},
		when: ContextKeyExpr.has('test.showHidden'),
	}));
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		command: { id: 'test.actions.visible', title: 'Visible' },
	}));
	const contexts = registrations.add(new ContextKeyService());
	const menus = new MenuService(new CommandService(new InstantiationService()), contexts);

	assert.deepEqual(menus.getMenuActions(menuId).flatMap(([, actions]) => actions.map(action => action.label)), ['Visible']);
	assert.equal(hiddenTitleReads, 0);
	contexts.setContext('test.showHidden', true);
	assert.deepEqual(menus.getMenuActions(menuId).flatMap(([, actions]) => actions.map(action => action.label)), ['Hidden', 'Visible']);
	assert.ok(hiddenTitleReads > 0);
});

test('registered submenus and commands refresh when the language changes', () => {
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.actions.localization');
	const childMenuId = new MenuId('test.actions.localization.child');
	const commandId = 'test.actions.localization.command';
	const title = localize2('palette', 'Chat: {0}', localize2('open', 'Open'));
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		title: localize2({ bundle: 'ash.menu', key: 'file' }, 'File'),
		submenu: childMenuId,
	}));
	registrations.add(registerAction2(class extends Action2 {
		constructor() {
			super({ id: commandId, title, tooltip: localize2('openTip', 'Open chat'), menu: { id: childMenuId } });
		}
		override run(): void { }
	}));
	assert.equal(CommandsRegistry.getCommands().get(commandId)?.metadata?.title, title);
	setNlsMessages('en', {});
	try {
		const commands = new CommandService(new InstantiationService());
		const contexts = registrations.add(new ContextKeyService());
		const menu = registrations.add(new MenuService(commands, contexts).createMenu(menuId));
		const changes: boolean[] = [];
		registrations.add(menu.onDidChange((event) => changes.push(event.isStructuralChange)));
		const labels = () => {
			const submenu = menu.getActions()[0][1][0];
			assert.ok(submenu instanceof SubmenuItemAction);
			return [submenu.label, submenu.actions[0].label, submenu.actions[0].tooltip];
		};

		assert.deepEqual(labels(), ['File', 'Chat: Open', 'Open chat']);
		setNlsMessages('zh-CN', { 'ash.menu': { file: '文件' }, ash: { palette: '聊天：{0}', open: '打开', openTip: '打开聊天' } });
		assert.deepEqual(labels(), ['文件', '聊天：打开', '打开聊天']);
		assert.equal(title.original, 'Chat: Open');
		setNlsMessages('en', {});
		assert.deepEqual(changes, [true, true]);
		assert.deepEqual(labels(), ['File', 'Chat: Open', 'Open chat']);
	} finally {
		resetNlsResolver();
	}
});


test('action registration retains parameter schemas and constraints for command consumers', async () => {
	class ValidatedAction extends Action2 {
		constructor() {
			super({
				id: 'test.actions.metadata', title: 'Validated action',
				metadata: { title: 'Count', description: 'A number', args: [{ name: 'count', constraint: 'number', schema: { type: 'number' } }] },
			});
		}
		public override run(_accessor: ServicesAccessor, ...args: readonly unknown[]): unknown { return args[0]; }
	}
	using services = new InstantiationService();
	using commands = new CommandService(services);
	const registration = registerAction2(ValidatedAction);
	try {
		assert.deepEqual(CommandsRegistry.getCommands().get('test.actions.metadata')!.metadata, new ValidatedAction().desc.metadata);
		assert.equal(await commands.executeCommand('test.actions.metadata', 4), 4);
		await assert.rejects(commands.executeCommand('test.actions.metadata', 'four'), TypeError);
	} finally {
		registration.dispose();
	}
	assert.equal(CommandsRegistry.getCommands().get('test.actions.metadata'), undefined);
});
