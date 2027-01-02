import type { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { ContextKeyService } from '../../../contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { CommandsRegistry } from '../../../commands/common/commands.js';
import { CommandService } from '../../../../workbench/services/commands/common/commandService.js';
import { NullTelemetryService, NullTelemetryServiceShape } from '../../../telemetry/common/telemetryUtils.js';
import { BrowserStorageService } from '../../../../workbench/services/storage/browser/storageService.js';
import { MenuId, MenuRegistry, type MenuItemAction, SubmenuItemAction } from '../../common/actions.js';
import { MenuService } from '../../common/menuService.js';
import { HiddenItemStrategy, MenuWorkbenchToolBar, ToolBarMenu, WorkbenchToolBar } from '../../browser/toolbar.js';
import { createTestMenuToolbarServices } from './testMenuToolbarServices.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ContextKeyExpr } from '../../../contextkey/common/contextkey.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { h } from '../../../../base/browser/dom.js';
import { Event } from '../../../../base/common/event.js';
import { Action, ActionRunner, Separator } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import type { INotificationService } from '../../../notification/common/notification.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { DropdownWithPrimaryActionViewItem } from '../../browser/dropdownWithPrimaryActionViewItem.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';

suite('Toolbar open menu refreshes', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a split action accepts focus at either edge and keeps its enabled half reachable', () => {
		const dom = new JSDOM('<body></body>');
		try {
			using primary = new Action('new', 'New');
			using dropdown = new Action('profiles', 'Profiles');
			using bar = new ActionBar(dom.window.document.body, {
				actions: [testAction('before'), primary, testAction('after')],
				actionViewItemProvider: item => item === primary ? new DropdownWithPrimaryActionViewItem(
					primary, dropdown, [testAction('cmd')], { showContextMenu() { } }) : undefined,
			});
			const [before, main, more, after] = bar.domNode.querySelectorAll('button');
			const press = (key: string, target: HTMLButtonElement) => {
				dom.window.document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
				assert.equal(dom.window.document.activeElement, target);
				assert.deepEqual([...bar.domNode.querySelectorAll('button[tabindex="0"]')], [target]);
			};
			bar.focus(2);
			press('ArrowLeft', more!);
			press('ArrowLeft', main!);
			press('ArrowLeft', before!);
			press('ArrowRight', main!);
			press('ArrowRight', more!);
			press('ArrowRight', after!);
			primary.enabled = false;
			press('ArrowLeft', more!);
			press('ArrowLeft', before!);
			press('ArrowRight', more!);
			press('ArrowRight', after!);
			dropdown.enabled = false;
			press('ArrowLeft', before!);
			primary.enabled = true;
			press('ArrowRight', main!);
			press('ArrowRight', after!);
			bar.focus(1);
			dropdown.enabled = true;
			primary.enabled = false;
			assert.equal(main!.tabIndex, -1);
			assert.equal(more!.tabIndex, 0);
			dropdown.enabled = false;
			assert.equal(more!.tabIndex, -1);
			assert.equal(before!.tabIndex, 0);
		} finally { dom.window.close(); }
	});

	test('vertical arrows open a split menu from the primary button only when requested', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			for (const openMenuOnVerticalArrows of [undefined, true]) {
				let menu: import('../../../../base/browser/contextmenu.js').IContextMenuDelegate | undefined;
				using item = new DropdownWithPrimaryActionViewItem(testAction('new'), testAction('options'), [testAction('import')],
					{ showContextMenu: delegate => { menu = delegate; } }, { openMenuOnVerticalArrows });
				const container = h(dom.window.document, 'div');
				item.render(container);
				const primary = container.querySelector('button')!;
				for (const key of ['ArrowUp', 'ArrowDown']) {
					const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
					primary.dispatchEvent(event);
					assert.equal(event.defaultPrevented, !!openMenuOnVerticalArrows);
					assert.equal(menu?.autoSelectItem, openMenuOnVerticalArrows);
					menu?.onHide?.(true);
					menu = undefined;
				}
			}
		} finally {
			dom.window.close();
		}
	});

	test('split dropdowns retain their menu and keyboard focus through a toolbar refresh', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			const { ToolBar } = await import('../../../../base/browser/ui/toolbar/toolbar.js');
			let menu: import('../../../../base/browser/contextmenu.js').IContextMenuDelegate | undefined;
			const provider = { showContextMenu(options: NonNullable<typeof menu>) { menu = options; } };
			using toolbar = new ToolBar(dom.window.document.body, {
				contextMenuProvider: provider,
				actionViewItemProvider: item => new DropdownWithPrimaryActionViewItem({ ...item, enabled: item.label !== 'Settings only' }, testAction('profiles'), [testAction('shell')], provider),
			});
			toolbar.setActions([testAction('new')]);
			const selector = '.ash-dropdown-with-primary-dropdown button';
			const trigger = toolbar.element.querySelector<HTMLButtonElement>(selector)!;
			trigger.focus();
			trigger.click();
			toolbar.setActions([{ ...testAction('new'), label: 'Updated new' }]);
			assert.equal(trigger.isConnected, true);
			assert.equal(menu!.cancellationToken?.isCancellationRequested, false);
			menu!.onHide?.(true);
			await Promise.resolve();
			const updated = toolbar.element.querySelector<HTMLButtonElement>(selector)!;
			assert.notEqual(updated, trigger);
			assert.equal(dom.window.document.activeElement, updated);
			assert.equal(toolbar.element.querySelector('.ash-dropdown-with-primary-primary button')?.textContent, 'Updated new');
			toolbar.setActions([{ ...testAction('new'), label: 'Settings only' }]);
			const settings = toolbar.element.querySelector<HTMLButtonElement>(selector)!;
			assert.equal(toolbar.element.querySelector<HTMLButtonElement>('.ash-dropdown-with-primary-primary button')?.disabled, true);
			assert.equal(settings.tabIndex, 0);
			assert.equal(dom.window.document.activeElement, settings);
		} finally {
			dom.window.close();
		}
	});

	test('More Actions stays open until dismissal when its last secondary action is removed', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			const { ToolBar } = await import('../../../../base/browser/ui/toolbar/toolbar.js');
			let menu: import('../../../../base/browser/contextmenu.js').IContextMenuDelegate | undefined;
			using toolbar = new ToolBar(dom.window.document.body, { contextMenuProvider: { showContextMenu(options) { menu = options; } } });
			toolbar.setActions([testAction('primary')], [testAction('secondary')]);
			const trigger = toolbar.element.querySelector<HTMLButtonElement>('[data-action-id="ash.toolbar.moreActions"] button')!;
			trigger.focus();
			trigger.click();
			toolbar.setActions([{ ...testAction('primary'), label: 'Updated primary' }], []);
			assert.equal(trigger.isConnected, true);
			assert.equal(menu!.cancellationToken?.isCancellationRequested, false);
			assert.deepEqual(menu!.getActions().map(action => action.id), ['secondary']);
			menu!.onHide?.(true);
			await Promise.resolve();
			assert.equal(trigger.isConnected, false);
			const primary = toolbar.element.querySelector('button');
			assert.equal(primary?.textContent, 'Updated primary');
			assert.equal(dom.window.document.activeElement, primary);
		} finally {
			dom.window.close();
		}
	});
});

test('toolbar submenu items retain toolbar button semantics', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: dom.window,
	});
	const [
		{ MenuId, SubmenuItemAction },
		{ createActionViewItem },
		{ Lxicon },
	] =
		await Promise.all([
			import('../../../../platform/actions/common/actions.js'),
			import('../../../../platform/actions/browser/menuEntryActionViewItem.js'),
			import('../../../../base/common/lxicons.js'),
		]);
	let shownOptions:
		| import('../../../../base/browser/contextmenu.js').IContextMenuDelegate
		| undefined;
	const childAction = {
		id: 'test.toolbar.child',
		label: 'Child',
		tooltip: 'Child',
		enabled: true,
		run() { },
	};
	const item = createActionViewItem(
		new SubmenuItemAction({
			title: 'More',
			submenu: MenuId.for('test.toolbar.submenu'),
			icon: Lxicon.listFilter,
		}, undefined, [childAction]),
		{
			showContextMenu(options) {
				shownOptions = options;
			},
		},
	);
	assert.ok(item);
	const container = h(dom.window.document, 'div');
	dom.window.document.body.append(container);

	item.render(container);

	const button = container.querySelector('button');
	assert.ok(button instanceof dom.window.HTMLButtonElement);
	assert.equal(button.hasAttribute('role'), false);
	assert.equal(button.getAttribute('aria-haspopup'), 'menu');
	assert.ok(button.querySelector('[data-ash-icon-id="list-filter"]'));
	assert.equal(button.querySelector('.ash-dropdown-menu-indicator > .ash-icon')?.getAttribute('data-ash-icon-id'), 'chevron-down');
	button.click();
	assert.ok(shownOptions);
	assert.equal(shownOptions.getAnchor(), button);
	assert.deepEqual(shownOptions.getActions(), [childAction]);
	assert.equal(button.getAttribute('aria-expanded'), 'true');
	shownOptions.onHide?.(false);
	assert.equal(button.getAttribute('aria-expanded'), 'false');

	item.dispose();
	dom.window.close();
	Reflect.deleteProperty(globalThis, 'window');
});

test('Agent Window separates quiet split actions while preserving menu buttons and filled actions', () => {
	const dom = new JSDOM('<body class="ash-sessions-window"></body>');
	try {
		const menu = new ToolBarMenu('media', 'Media', [testAction('image')], Lxicon.image);
		const shapes = { ...testAction('rectangle'), icon: Lxicon.square, dropdown: { label: 'Shapes', actions: [testAction('ellipse')] } };
		const filled = { ...shapes, id: 'create', presentation: 'primary' as const };
		const declared = new SubmenuItemAction({ title: 'Tools', submenu: MenuId.for('test.agent.tools'), isSplitButton: true }, undefined, [testAction('select'), testAction('hand')]);
		using toolbar = new WorkbenchToolBar(dom.window.document.body, { showContextMenu() { } }, { iconOnly: true });
		toolbar.setActions([menu, shapes, declared, filled]);
		const [media, shape, tools, create] = [...toolbar.element.children];
		assert.equal(media.querySelectorAll('button').length, 1);
		for (const split of [shape, tools]) {
			assert.ok(split.classList.contains('separated'));
			assert.equal(split.querySelectorAll('button').length, 2);
			assert.ok(split.querySelector('.ash-split-action-dropdown .ash-icon-chevron-down-micro'));
		}
		assert.ok(create.classList.contains('primary'));
		assert.ok(!create.classList.contains('separated'));
	} finally { dom.window.close(); }
});

test('split toolbar representations propagate replaced runners and context to both triggers', async () => {
	const [{ ToolBar }, { DropdownWithPrimaryActionViewItem }, { DropdownWithDefaultActionViewItem }, { MenuId, SubmenuItemAction }] = await Promise.all([
		import('../../../../base/browser/ui/toolbar/toolbar.js'),
		import('../../browser/dropdownWithPrimaryActionViewItem.js'),
		import('../../browser/menuEntryActionViewItem.js'),
		import('../../common/actions.js'),
	]);
	for (const split of ['primary', 'default'] as const) {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using runner = new ActionRunner();
			const calls: unknown[] = [];
			const primary = { ...testAction('primary'), run(context: unknown) { calls.push(context); } };
			const secondary = { ...testAction('secondary'), run(context: unknown) { calls.push(context); } };
			let menu: import('../../../../base/browser/contextmenu.js').IContextMenuDelegate | undefined;
			const provider = { showContextMenu(delegate: NonNullable<typeof menu>) { menu = delegate; } };
			const submenu = new SubmenuItemAction({ title: 'Split', submenu: MenuId.for(`split-${split}`) }, undefined, [primary, secondary]);
			using toolbar = new ToolBar(dom.window.document.body, {
				contextMenuProvider: provider,
				actionViewItemProvider: () => split === 'primary'
					? new DropdownWithPrimaryActionViewItem(primary, testAction('menu'), [secondary], provider)
					: new DropdownWithDefaultActionViewItem(submenu, provider),
			});
			toolbar.setActions([split === 'primary' ? primary : submenu]);
			const indicator = toolbar.element.querySelector('.ash-split-action-dropdown .ash-dropdown-menu-indicator > .ash-icon')!;
			assert.equal(indicator.getAttribute('data-ash-icon-id'), 'chevron-down-compact');
			toolbar.actionRunner = runner;
			toolbar.context = 'shared';
			toolbar.element.querySelector<HTMLButtonElement>('button')!.click();
			toolbar.element.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.click();
			assert.equal(menu!.actionRunner, runner);
			await menu!.actionRunner!.run(secondary, menu!.getActionsContext?.());
			assert.deepEqual(calls, ['shared', 'shared']);
			menu!.onHide?.(true);
		} finally { dom.window.close(); }
	}
});

test('WorkbenchToolBar shares dropdown actions with overflow and cancels only its own menu', async () => {
	const { ToolBarMenu, WorkbenchToolBar } = await import('../../browser/toolbar.js');
	const dom = new JSDOM('<!doctype html><body></body>');
	try {
		const requests: import('../../../../base/browser/contextmenu.js').IContextMenuDelegate[] = [];
		const provider = { showContextMenu(request: typeof requests[number]) { requests.push(request); } };
		let width = 100;
		dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 30 }) as DOMRect;
		using toolbar = new WorkbenchToolBar(dom.window.document.body, provider, {
			responsiveBehavior: { enabled: true, getAvailableWidth: () => width },
		});
		using other = new WorkbenchToolBar(dom.window.document.body, provider, { compactIndicator: true });
		const primary = testAction('line');
		const children = [primary, testAction('curve')];
		const split = { ...primary, dropdown: { label: 'Draw', actions: children, separateButtons: true } };
		const menu = new ToolBarMenu('view', 'View', [testAction('grid')], undefined, { checked: true });
		toolbar.setActions([split, menu]);
		other.setActions([menu]);
		assert.equal(other.element.querySelector('.ash-dropdown-menu-indicator > .ash-icon')?.getAttribute('data-ash-icon-id'), 'chevron-down-compact');
		other.element.querySelector<HTMLButtonElement>('button')!.click();
		toolbar.element.querySelector<HTMLButtonElement>('.ash-split-action.separated .ash-split-action-dropdown button')!.click();
		assert.deepEqual(requests[1].getActions(), children);
		toolbar.hideDropdown();
		assert.equal(requests[0].cancellationToken!.isCancellationRequested, false);
		assert.equal(requests[1].cancellationToken!.isCancellationRequested, true);
		requests[1].onHide?.(true);
		assert.equal(toolbar.isDropdownVisible, false);

		width = 30;
		toolbar.relayout();
		toolbar.element.querySelector<HTMLButtonElement>('.ash-toolbar-more-actions button')!.click();
		const [draw, view] = requests[2].getActions();
		assert.ok(draw instanceof ToolBarMenu);
		assert.notEqual(draw.id, primary.id);
		assert.equal(draw.label, 'Draw');
		assert.deepEqual(draw.actions, children);
		assert.equal(view, menu);
		assert.equal(view.checked, true);
		toolbar.hideDropdown();
		assert.equal(requests[2].cancellationToken!.isCancellationRequested, true);
		requests[2].onHide?.(true);
		requests[0].onHide?.(true);
	} finally { dom.window.close(); }
});

test('menu entry actions switch to their alternative while Alt is held', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const [
		{ ModifierKeyEmitter },
		{ MenuItemAction },
		{ ContextKeyService },
		{ createActionViewItem },
	] = await Promise.all([
		import('../../../../base/browser/dom.js'),
		import('../../../../platform/actions/common/actions.js'),
		import('../../../../platform/contextkey/browser/contextKeyService.js'),
		import('../../../../platform/actions/browser/menuEntryActionViewItem.js'),
	]);
	const runs: string[] = [];
	const commandService = {
		executeCommand: async (id: string) => {
			runs.push(id);
		},
	} as unknown as import('../../../../platform/commands/common/commands.js').ICommandService;
	using contexts = new ContextKeyService();
	const alternate = { id: 'test.toolbar.alternative', title: 'Alternative' };
	const primary = new MenuItemAction(
		{ id: 'test.toolbar.primary', title: 'Primary' },
		alternate,
		undefined,
		undefined,
		undefined,
		contexts,
		commandService,
	);
	const item = createActionViewItem(primary, { showContextMenu() { } });
	assert.ok(item);
	const container = h(dom.window.document, 'div');
	dom.window.document.body.append(container);
	item.render(container);
	const button = container.querySelector('button');
	assert.ok(button instanceof dom.window.HTMLButtonElement);

	container.classList.add('ash-reduce-motion');
	dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
	assert.equal(button.textContent, 'Primary');
	container.dispatchEvent(new dom.window.MouseEvent('mouseenter'));
	assert.equal(button.textContent, 'Alternative');
	button.click();
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(runs, ['test.toolbar.alternative']);

	dom.window.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: 'Alt' }));
	assert.equal(button.textContent, 'Primary');
	button.click();
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.deepEqual(runs, ['test.toolbar.alternative', 'test.toolbar.primary']);

	item.dispose();
	ModifierKeyEmitter.disposeInstance(dom.window as unknown as Window);
	dom.window.close();
});

test('split primary menu commands preserve modifiers without changing their dropdown', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const [{ ModifierKeyEmitter }, { MenuItemAction }, { ContextKeyService }, { DropdownWithPrimaryActionViewItem }] = await Promise.all([
		import('../../../../base/browser/dom.js'),
		import('../../common/actions.js'),
		import('../../../contextkey/browser/contextKeyService.js'),
		import('../../browser/dropdownWithPrimaryActionViewItem.js'),
	]);
	try {
		using contexts = new ContextKeyService();
		const runs: Array<{ id: string; args: readonly unknown[]; }> = [];
		const commands = { executeCommand: async (id: string, ...args: readonly unknown[]) => { runs.push({ id, args }); } } as unknown as import('../../../commands/common/commands.js').ICommandService;
		const alternate = { id: 'split.alternate', title: 'Split' };
		const action = new MenuItemAction({ id: 'split.primary', title: 'New' }, alternate, { arg: 'origin' }, undefined, undefined, contexts, commands);
		let shown: import('../../../../base/browser/contextmenu.js').IContextMenuDelegate | undefined;
		const menuAction = testAction('profiles');
		const profile = testAction('shell');
		using item = new DropdownWithPrimaryActionViewItem(action, menuAction, [profile], { showContextMenu(delegate) { shown = delegate; } });
		const container = h(dom.window.document, 'div');
		dom.window.document.body.append(container);
		item.render(container);
		const primary = container.querySelector<HTMLButtonElement>('.ash-split-action-primary button')!;
		const dropdown = container.querySelector<HTMLButtonElement>('.ash-split-action-dropdown button')!;
		primary.click();
		primary.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, altKey: true }));
		assert.equal(primary.getAttribute('aria-label'), 'Split');
		primary.click();
		dropdown.click();
		assert.deepEqual(shown!.getActions(), [profile]);
		assert.equal(dropdown.getAttribute('aria-label'), 'profiles');
		shown!.onHide?.(true);
		dom.window.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: 'Alt' }));
		assert.equal(primary.getAttribute('aria-label'), 'New');
		primary.click();
		assert.deepEqual(runs, [
			{ id: 'split.primary', args: ['origin'] },
			{ id: 'split.alternate', args: ['origin'] },
			{ id: 'split.primary', args: ['origin'] },
		]);
	} finally {
		ModifierKeyEmitter.disposeInstance(dom.window as unknown as Window);
		dom.window.close();
	}
});

test('DropdownWithPrimaryActionViewItem presents one split toolbar item', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const [
		{ DropdownWithPrimaryActionViewItem },
		{ ToolBar },
	] = await Promise.all([
		import('../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js'),
		import('../../../../base/browser/ui/toolbar/toolbar.js'),
	]);
	let shownOptions: import('../../../../base/browser/contextmenu.js').IContextMenuDelegate | undefined;
	const contextMenuProvider = {
		showContextMenu(options: import('../../../../base/browser/contextmenu.js').IContextMenuDelegate) {
			shownOptions = options;
		},
	};
	let primaryRuns = 0;
	const primaryAction = { ...testAction('new'), run: () => primaryRuns++ };
	const dropdownAction = testAction('select-profile');
	let splitViewItem: import('../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js').DropdownWithPrimaryActionViewItem | undefined;
	using toolbar = new ToolBar(dom.window.document.body, {
		contextMenuProvider,
		actionViewItemProvider: (item, options) => {
			splitViewItem = new DropdownWithPrimaryActionViewItem(item, dropdownAction, [testAction('cmd')], contextMenuProvider, options);
			return splitViewItem;
		},
	});
	toolbar.setActions([primaryAction]);
	dom.window.document.body.append(toolbar.element);
	assert.ok(splitViewItem);
	const visibility: boolean[] = [];
	splitViewItem.onDidChangeDropdownVisibility((visible) => visibility.push(visible));

	const splitItem = toolbar.element.querySelector<HTMLElement>('.ash-dropdown-with-primary-action-view-item');
	const primaryButton = splitItem?.querySelector<HTMLButtonElement>('.ash-dropdown-with-primary-primary > .ash-button');
	const dropdownButton = splitItem?.querySelector<HTMLButtonElement>('.ash-dropdown-with-primary-dropdown > .ash-button');
	assert.ok(splitItem);
	assert.ok(primaryButton);
	assert.ok(dropdownButton);
	assert.equal(toolbar.element.querySelectorAll(':scope > .ash-action-view-item').length, 1);
	assert.equal(primaryButton.tabIndex, 0);
	assert.equal(dropdownButton.tabIndex, -1);

	primaryButton.click();
	assert.equal(primaryRuns, 1);
	primaryButton.focus();
	primaryButton.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
	assert.equal(dom.window.document.activeElement, dropdownButton);
	assert.equal(primaryButton.tabIndex, -1);
	assert.equal(dropdownButton.tabIndex, 0);
	dropdownButton.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowLeft' }));
	assert.equal(dom.window.document.activeElement, primaryButton);

	dropdownButton.click();
	assert.equal(shownOptions?.getAnchor(), dropdownButton);
	assert.deepEqual(shownOptions?.getActions().map(({ id }) => id), ['cmd']);
	assert.equal(dropdownButton.getAttribute('aria-expanded'), 'true');
	assert.equal(splitItem.classList.contains('active'), true);
	shownOptions?.onHide?.(false);
	assert.equal(dropdownButton.getAttribute('aria-expanded'), 'false');
	assert.equal(splitItem.classList.contains('active'), false);
	assert.deepEqual(visibility, [true, false]);

	splitViewItem.update(testAction('select-other'), [testAction('other')]);
	const updatedDropdownButton = splitItem.querySelector<HTMLButtonElement>('.ash-dropdown-with-primary-dropdown > .ash-button');
	assert.ok(updatedDropdownButton);
	assert.notEqual(updatedDropdownButton, dropdownButton);
	splitViewItem.focus(true);
	assert.equal(dom.window.document.activeElement, updatedDropdownButton);
	splitViewItem.showDropdown();
	assert.deepEqual(shownOptions?.getActions().map(({ id }) => id), ['other']);
	assert.equal(splitItem.classList.contains('active'), true);
	splitViewItem.update(testAction('select-final'), [testAction('final')]);
	assert.equal(splitItem.classList.contains('active'), false);
	splitViewItem.showDropdown();
	assert.deepEqual(shownOptions?.getActions().map(({ id }) => id), ['final']);
	shownOptions?.onHide?.(false);
	assert.deepEqual(visibility, [true, false, true, false, true, false]);

	dom.window.close();
});

test('menu action grouping supports primary predicates, separators, and submenu inlining', async () => {
	const [
		{ Separator, SubmenuAction },
		{ getActionBarActions, getFlatContextMenuActions },
	] = await Promise.all([
		import('../../../../base/common/actions.js'),
		import('../../../../platform/actions/browser/menuEntryActionViewItem.js'),
	]);
	const first = testAction('first');
	const second = testAction('second');
	const child = testAction('child');
	const trailing = testAction('trailing');
	const submenu = new SubmenuAction('submenu', 'Submenu', [child]);
	const groups = [
		['primary.one', [first]],
		['primary.two', [submenu]],
		['secondary.one', [second]],
		['secondary.two', [trailing]],
	] as const;

	const grouped = getActionBarActions(
		groups,
		(group) => group.startsWith('primary.'),
		(action) => action === submenu,
		true,
	);

	assert.deepEqual(grouped.primary.map(({ id }) => id), [
		'first',
		Separator.ID,
		'child',
	]);
	assert.deepEqual(grouped.secondary.map(({ id }) => id), [
		'second',
		Separator.ID,
		'trailing',
	]);
	assert.deepEqual(
		getFlatContextMenuActions(groups).map(({ id }) => id),
		['first', Separator.ID, 'submenu', Separator.ID, 'second', Separator.ID, 'trailing'],
	);
});

test('menu toolbar applies custom primary groups and submenu inlining', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const [
		{ SubmenuAction },
		{ Event },
		{ MenuId },
		{ MenuWorkbenchToolBar },
	] = await Promise.all([
		import('../../../../base/common/actions.js'),
		import('../../../../base/common/event.js'),
		import('../../../../platform/actions/common/actions.js'),
		import('../../../../platform/actions/browser/toolbar.js'),
	]);
	const child = testAction('inline-child');
	const secondary = testAction('secondary');
	const groups = [
		['inline', [new SubmenuAction('submenu', 'Submenu', [child])]],
		['secondary', [secondary]],
	] as const;
	const menu = {
		onDidChange: Event.None,
		getActions: () => groups,
		flushChanges: () => false,
		dispose() { },
		[Symbol.dispose]() { },
	};
	const menuService = {
		_serviceBrand: undefined,
		createMenu: () => menu,
		getMenuActions: () => groups,
		getMenuContexts: () => new Set<string>(),
		resetHiddenStates() { },
	} as import('../../../../platform/actions/common/actions.js').IMenuService;
	using toolbarServices = createTestMenuToolbarServices(menuService, { showContextMenu() { } });
	using toolbar = toolbarServices.createInstance(MenuWorkbenchToolBar, dom.window.document.body, MenuId.for('test.toolbar.custom-groups'), {
		toolbarOptions: {
			primaryGroup: 'inline',
			shouldInlineSubmenu: () => true,
		},
	});

	assert.deepEqual(
		[...toolbar.element.querySelectorAll<HTMLElement>('[data-action-id]')]
			.map(({ dataset }) => dataset.actionId),
		['inline-child', 'ash.toolbar.moreActions'],
	);
	dom.window.close();
});

test('workbench toolbar adapts manually supplied platform menu actions', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: dom.window,
	});
	const [
		{ MenuId, MenuRegistry },
		{ MenuService },
		{ CommandsRegistry },
		{ ContextKeyService },
		{ InstantiationService },
		{ CommandService },
		{ DisposableStore },
		{ WorkbenchToolBar },
	] = await Promise.all([
		import('../../../../platform/actions/common/actions.js'),
		import('../../../../platform/actions/common/menuService.js'),
		import('../../../../platform/commands/common/commands.js'),
		import('../../../../platform/contextkey/browser/contextKeyService.js'),
		import('../../../../platform/instantiation/common/instantiationService.js'),
		import('../../../../workbench/services/commands/common/commandService.js'),
		import('../../../../base/common/lifecycle.js'),
		import('../../../../platform/actions/browser/toolbar.js'),
	]);
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.toolbar.workbench');
	const commandId = 'test.toolbar.workbench.action';
	registrations.add(CommandsRegistry.register(commandId, () => undefined));
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		command: { id: commandId, title: 'Workbench action' },
		group: 'navigation',
	}));
	const commands = new CommandService(new InstantiationService());
	const contexts = registrations.add(new ContextKeyService());
	const menus = new MenuService(commands, contexts);
	const action = menus.getMenuActions(menuId)[0]?.[1][0];
	assert.ok(action);
	const toolbar = new WorkbenchToolBar(dom.window.document.body, { showContextMenu() { } });
	toolbar.setActions([action]);
	dom.window.document.body.append(toolbar.element);

	assert.equal(toolbar.element.querySelector('.ash-menu-entry button')?.textContent, 'Workbench action');

	toolbar.dispose();
	dom.window.close();
	Reflect.deleteProperty(globalThis, 'window');
});

test('menu toolbar keeps navigation inline and moves other groups into More Actions', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: dom.window,
	});
	const [
		{ MenuId, MenuRegistry },
		{ MenuService },
		{ CommandsRegistry },
		{ ContextKeyService },
		{ InstantiationService },
		{ CommandService },
		{ DisposableStore },
		{ MenuWorkbenchToolBar },
	] = await Promise.all([
		import('../../../../platform/actions/common/actions.js'),
		import('../../../../platform/actions/common/menuService.js'),
		import('../../../../platform/commands/common/commands.js'),
		import('../../../../platform/contextkey/browser/contextKeyService.js'),
		import('../../../../platform/instantiation/common/instantiationService.js'),
		import('../../../../workbench/services/commands/common/commandService.js'),
		import('../../../../base/common/lifecycle.js'),
		import('../../../../platform/actions/browser/toolbar.js'),
	]);
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.toolbar.groups');
	registrations.add(CommandsRegistry.register(
		'test.toolbar.navigation',
		() => undefined,
	));
	registrations.add(CommandsRegistry.register(
		'test.toolbar.secondary',
		() => undefined,
	));
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		command: {
			id: 'test.toolbar.navigation',
			title: 'Navigation',
		},
		group: 'navigation',
	}));
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		command: {
			id: 'test.toolbar.secondary',
			title: 'Secondary',
		},
		group: 'other',
	}));
	const commands = new CommandService(new InstantiationService());
	const contexts = registrations.add(new ContextKeyService());
	const menus = new MenuService(commands, contexts);
	let shownOptions:
		| import('../../../../base/browser/contextmenu.js').IContextMenuDelegate
		| undefined;
	using toolbarServices = createTestMenuToolbarServices(menus, {
		showContextMenu(options) {
			shownOptions = options;
		},
	});
	const toolbar = toolbarServices.createInstance(MenuWorkbenchToolBar, dom.window.document.body, menuId, undefined);
	dom.window.document.body.append(toolbar.element);

	const buttons = toolbar.element.querySelectorAll('button');
	assert.equal(buttons.length, 2);
	assert.equal(buttons[0]?.textContent, 'Navigation');
	assert.equal(buttons[1]?.title, 'More Actions');
	assert.equal(toolbar.element.textContent?.includes('Secondary'), false);
	buttons[1]?.click();
	assert.deepEqual(
		shownOptions?.getActions().map(({ id }) => id),
		['test.toolbar.secondary'],
	);
	shownOptions?.onHide?.(true);
	toolbar.setAdditionalActions([testAction('edit')], [testAction('details')], [testAction('pinned')]);
	assert.deepEqual([...toolbar.element.querySelectorAll('button')].map(button => button.title || button.textContent),
		['Navigation', 'edit', 'More Actions', 'pinned']);
	toolbar.element.querySelector<HTMLButtonElement>('.ash-toolbar-more-actions button')!.click();
	assert.deepEqual(shownOptions?.getActions().map(item => item.id), ['test.toolbar.secondary', Separator.ID, 'details']);
	shownOptions?.onHide?.(true);
	assert.throws(
		() => toolbar.setActions([]),
		/actions are owned by its MenuId/,
	);

	toolbar.dispose();
	dom.window.close();
	Reflect.deleteProperty(globalThis, 'window');
});

test('menu toolbar projects empty state as a stable visual class', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: dom.window,
	});
	const [
		{ MenuId, MenuRegistry },
		{ MenuService },
		{ CommandsRegistry },
		{ ContextKeyService },
		{ InstantiationService },
		{ CommandService },
		{ DisposableStore },
		{ MenuWorkbenchToolBar },
	] = await Promise.all([
		import('../../../../platform/actions/common/actions.js'),
		import('../../../../platform/actions/common/menuService.js'),
		import('../../../../platform/commands/common/commands.js'),
		import('../../../../platform/contextkey/browser/contextKeyService.js'),
		import('../../../../platform/instantiation/common/instantiationService.js'),
		import('../../../../workbench/services/commands/common/commandService.js'),
		import('../../../../base/common/lifecycle.js'),
		import('../../../../platform/actions/browser/toolbar.js'),
	]);
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.toolbar.empty-state');
	const actionId = 'test.toolbar.visible-action';
	registrations.add(CommandsRegistry.register(actionId, () => undefined));
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		command: { id: actionId, title: 'Visible action' },
		group: 'navigation',
		when: ContextKeyExpr.and(ContextKeyExpr.has('test.toolbar.visible'), ContextKeyExpr.has('test.toolbar.available')),
	}));
	const contexts = registrations.add(new ContextKeyService());
	using toolbarServices = createTestMenuToolbarServices(new MenuService(new CommandService(new InstantiationService()), contexts), { showContextMenu() { } });
	const toolbar = toolbarServices.createInstance(MenuWorkbenchToolBar, dom.window.document.body, menuId, undefined);
	dom.window.document.body.append(toolbar.element);
	let menuChanges = 0;
	toolbar.onDidChangeMenuItems(() => menuChanges++);

	assert.equal(toolbar.element.hidden, true);
	assert.equal(toolbar.element.classList.contains('empty'), true);
	contexts.setContext('test.toolbar.available', true);
	assert.equal(menuChanges, 0);
	contexts.setContext('test.toolbar.visible', true);
	assert.equal(menuChanges, 1);
	assert.equal(toolbar.element.hidden, false);
	assert.equal(toolbar.element.classList.contains('empty'), false);
	contexts.setContext('test.toolbar.visible', false);
	assert.equal(menuChanges, 2);
	assert.equal(toolbar.element.hidden, true);
	assert.equal(toolbar.element.classList.contains('empty'), true);

	toolbar.dispose();
	dom.window.close();
	Reflect.deleteProperty(globalThis, 'window');
});

test('menu toolbar follows command and submenu view registrations in its window', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const { MenuId, MenuRegistry } = await import('../../common/actions.js');
	const { MenuService } = await import('../../common/menuService.js');
	const { IActionViewItemService } = await import('../../browser/actionViewItemService.js');
	const { MenuWorkbenchToolBar } = await import('../../browser/toolbar.js');
	const { ButtonActionViewItem } = await import('../../../../base/browser/ui/actionbar/actionViewItems.js');
	const { ContextKeyService } = await import('../../../contextkey/browser/contextKeyService.js');
	const { DisposableStore } = await import('../../../../base/common/lifecycle.js');
	try {
		using resources = new DisposableStore();
		const contextKeys = resources.add(new ContextKeyService());
		const { InstantiationService } = await import('../../../instantiation/common/instantiationService.js');
		const { CommandService } = await import('../../../../workbench/services/commands/common/commandService.js');
		const commands = resources.add(new CommandService(resources.add(new InstantiationService())));
		const menuService = new MenuService(commands, contextKeys);
		const services = resources.add(createTestMenuToolbarServices(menuService, { showContextMenu() { } }));
		const presentations = services.get(IActionViewItemService);
		const menu = MenuId.for('test.toolbar.viewItems');
		const submenu = MenuId.for('test.toolbar.viewItems.submenu');
		const commandId = 'test.toolbar.viewItems.command';
		resources.add(MenuRegistry.appendMenuItems([
			{ id: menu, item: { command: { id: commandId, title: 'Command' }, group: 'navigation', order: 1 } },
			{ id: menu, item: { submenu, title: 'Submenu', group: 'navigation', order: 2 } },
			{ id: submenu, item: { command: { id: 'test.toolbar.viewItems.child', title: 'Child' } } },
		]));
		let actionContext = { document: 'first' };
		const toolbar = resources.add(services.createInstance(MenuWorkbenchToolBar, dom.window.document.body, menu, { actionContext }));
		const labels = () => [...toolbar.element.querySelectorAll('button')].map(button => button.textContent);
		assert.deepEqual(labels(), ['Command', 'Submenu']);
		toolbar.element.querySelector('button')!.focus();
		const makeView = (label: string) => (action: import('../../../../base/common/actions.js').IAction) =>
			new ButtonActionViewItem({ ...action, label, run: (...args) => action.run(...args) });
		const commandView = resources.add(presentations.register(menu, commandId, (action, options, scope) => {
			assert.equal(scope, services);
			assert.equal(options.actionContext, actionContext);
			return makeView('Registered command')(action);
		}));
		actionContext = { document: 'second' };
		toolbar.context = actionContext;
		resources.add(presentations.register(menu, submenu, (action, options) => {
			assert.equal(options.actionContext, actionContext);
			return makeView('Registered submenu')(action);
		}));
		assert.deepEqual(labels(), ['Registered command', 'Registered submenu']);
		assert.equal(dom.window.document.activeElement, toolbar.element.querySelector('button'));
		const trigger = dom.window.document.activeElement;
		resources.add(presentations.register(submenu, commandId, makeView('Different menu')));
		assert.equal(dom.window.document.activeElement, trigger);
		commandView.dispose();
		assert.deepEqual(labels(), ['Command', 'Registered submenu']);
		assert.equal(dom.window.document.activeElement, toolbar.element.querySelector('button'));
	} finally {
		dom.window.close();
	}
});

test('menu toolbar retains action slots for enablement and toggle changes', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: dom.window,
	});
	const [
		{ MenuId, MenuRegistry },
		{ MenuService },
		{ CommandsRegistry },
		{ ContextKeyService },
		{ InstantiationService },
		{ CommandService },
		{ DisposableStore },
		{ MenuWorkbenchToolBar },
	] = await Promise.all([
		import('../../../../platform/actions/common/actions.js'),
		import('../../../../platform/actions/common/menuService.js'),
		import('../../../../platform/commands/common/commands.js'),
		import('../../../../platform/contextkey/browser/contextKeyService.js'),
		import('../../../../platform/instantiation/common/instantiationService.js'),
		import('../../../../workbench/services/commands/common/commandService.js'),
		import('../../../../base/common/lifecycle.js'),
		import('../../../../platform/actions/browser/toolbar.js'),
	]);
	using registrations = new DisposableStore();
	const menuId = new MenuId('test.toolbar.retained-actions');
	const actionId = 'test.toolbar.retained-action';
	registrations.add(CommandsRegistry.register(actionId, () => undefined));
	registrations.add(MenuRegistry.appendMenuItem(menuId, {
		command: {
			id: actionId,
			title: 'Retained action',
			precondition: ContextKeyExpr.has('test.toolbar.ready'),
			toggled: ContextKeyExpr.has('test.toolbar.active'),
		},
		group: 'navigation',
	}));
	const contexts = registrations.add(new ContextKeyService());
	using toolbarServices = createTestMenuToolbarServices(new MenuService(new CommandService(new InstantiationService()), contexts), { showContextMenu() { } });
	const toolbar = toolbarServices.createInstance(MenuWorkbenchToolBar, dom.window.document.body, menuId, undefined);
	dom.window.document.body.append(toolbar.element);
	const slot = toolbar.element.querySelector<HTMLElement>(`[data-action-id='${actionId}']`);
	assert.ok(slot);

	contexts.setContext('test.toolbar.ready', true);
	assert.equal(toolbar.element.querySelector(`[data-action-id='${actionId}']`), slot);
	assert.equal(slot.querySelector('button')?.disabled, false);
	toolbar.focus();
	assert.equal(dom.window.document.activeElement, slot.querySelector('button'));

	contexts.setContext('test.toolbar.active', true);
	assert.equal(toolbar.element.querySelector(`[data-action-id='${actionId}']`), slot);
	assert.equal(slot.querySelector('button')?.classList.contains('checked'), true);
	toolbar.focus();
	assert.equal(dom.window.document.activeElement, slot.querySelector('button'));

	toolbar.dispose();
	dom.window.close();
	Reflect.deleteProperty(globalThis, 'window');
});

test('More Actions opens an anchored Menu with actionable list items', async () => {
	const dom = new JSDOM('<!doctype html><body><main></main></body>');
	Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollTo', {
		configurable: true,
		value: () => { },
	});
	Object.defineProperty(dom.window.HTMLElement.prototype, 'getClientRects', {
		configurable: true,
		value: () => [{ width: 24, height: 24 }],
	});
	for (const [name, value] of Object.entries({
		window: dom.window,
		Node: dom.window.Node,
		Element: dom.window.Element,
		HTMLElement: dom.window.HTMLElement,
	})) {
		Object.defineProperty(globalThis, name, {
			configurable: true,
			value,
		});
	}
	const [
		{ Separator },
		{ ToolBar },
		{ ContextKeyService },
		{ MenuService },
		{ InstantiationService },
		{ CommandService },
		{ ContextViewService },
		{ ContextMenuService },
	] = await Promise.all([
		import('../../../../base/common/actions.js'),
		import('../../../../base/browser/ui/toolbar/toolbar.js'),
		import('../../../../platform/contextkey/browser/contextKeyService.js'),
		import('../../../../platform/actions/common/menuService.js'),
		import('../../../../platform/instantiation/common/instantiationService.js'),
		import('../../../../workbench/services/commands/common/commandService.js'),
		import('../../../../platform/contextview/browser/contextViewService.js'),
		import('../../../../platform/contextview/browser/contextMenuService.js'),
	]);
	const host = dom.window.document.querySelector<HTMLElement>('main');
	assert.ok(host);
	using contexts = new ContextKeyService();
	const commands = new CommandService(new InstantiationService());
	const menus = new MenuService(commands, contexts);
	using contextViews = new ContextViewService(host);
	const notificationMessages: string[] = [];
	let errorReported!: () => void;
	const errorFeedback = new Promise<void>(resolve => { errorReported = resolve; });
	const notifications = { error: (message: string) => { notificationMessages.push(message); errorReported(); } } as unknown as INotificationService;
	using contextMenus = new ContextMenuService(
		menus,
		contexts,
		{
			_serviceBrand: undefined,
			inChordMode: false,
			registerSchemaContribution: () => Disposable.None,
			getKeybindings: () => [],
			enableKeybindingHoldMode: () => undefined,
			onDidUpdateKeybindings: Event.None,
			resolveKeybinding() { throw new Error('Not used'); },
			resolveUserBinding() { return undefined; },
			lookupKeybindings() { return []; },
			lookupKeybinding() { return undefined; },
		},
		contextViews,
		notifications,
		NullTelemetryService,
	);
	const openingOrder: string[] = [];
	contextMenus.onDidShowContextMenu(() => openingOrder.push('show'));
	host.addEventListener('focusin', (event) => {
		if ((event.target as HTMLElement).closest('.ash-menu')) openingOrder.push('focus');
	});
	let cleared = 0;
	using toolbar = new ToolBar(dom.window.document.body, {
		contextMenuProvider: contextMenus,
		moreActionsPlacement: { beforeActionId: 'maximize' },
	});
	toolbar.setActions(
		[testAction('kill'), testAction('maximize'), testAction('close')],
		[
			testAction('clear', () => cleared++),
			new Separator(),
			{ ...testAction('output'), checked: true },
		],
	);
	host.append(toolbar.element);

	const more = toolbar.element.querySelector<HTMLButtonElement>("[data-action-id='ash.toolbar.moreActions'] button");
	assert.ok(more);
	more.click();

	const popup = host.querySelector<HTMLElement>('.ash-context-view .ash-menu');
	assert.ok(popup);
	assert.equal(popup.parentElement?.classList.contains('ash-context-view-menu'), true);
	assert.deepEqual(openingOrder, ['show', 'focus']);
	assert.equal(popup.getAttribute('role'), 'menu');
	assert.deepEqual(
		[...popup.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemcheckbox']")]
			.map((item) => item.textContent),
		['clear', 'output'],
	);
	assert.equal(popup.querySelectorAll('.ash-action-view-item-separator').length, 1);
	const popupItems = popup.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemcheckbox']");
	assert.equal(popupItems.length, 2);
	assert.equal([...popupItems].every((item) => item.querySelector(':scope > .ash-menu-leading-slot') !== null), true);
	const checkedPopupItem = popup.querySelector<HTMLElement>("[role='menuitemcheckbox']");
	assert.equal(checkedPopupItem?.getAttribute('aria-checked'), 'true');
	assert.equal(checkedPopupItem?.querySelector(':scope > .ash-menu-leading-check') !== null, true);
	assert.equal(checkedPopupItem?.querySelector(':scope > .ash-menu-leading-check > .ash-icon') !== null, true);
	popup.querySelector<HTMLButtonElement>("[data-action-id='clear'] button")?.click();
	await Promise.resolve();
	assert.equal(cleared, 1);
	assert.equal(more.getAttribute('aria-expanded'), 'false');

	toolbar.setActions([testAction('close')], [
		testAction('fail', async () => {
			await Promise.resolve();
			throw new Error('Action failed after the menu closed');
		}),
	]);
	const nextMore = toolbar.element.querySelector<HTMLButtonElement>(
		"[data-action-id='ash.toolbar.moreActions'] button",
	);
	assert.ok(nextMore);
	nextMore.click();
	host.querySelector<HTMLButtonElement>("[data-action-id='fail'] button")?.click();
	assert.equal(nextMore.getAttribute('aria-expanded'), 'false');
	assert.equal(host.querySelector('.ash-menu'), null);
	await errorFeedback;
	assert.deepEqual(notificationMessages, ['Action failed after the menu closed']);

	dom.window.close();
	for (const name of ['window', 'Node', 'Element', 'HTMLElement']) {
		Reflect.deleteProperty(globalThis, name);
	}
});

function testAction(id: string, run: () => unknown = () => undefined) {
	return {
		id,
		label: id,
		tooltip: id,
		enabled: true,
		run,
	};
}

suite('Toolbar customization and refresh', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('notifies once after a deferred refresh has actually removed the final actions', async () => {
		const dom = new JSDOM('<body></body>');
		try {
			using contexts = new ContextKeyService();
			using scope = new InstantiationService();
			using commands = new CommandService(scope);
			const menus = new MenuService(commands, contexts);
			let popup: IContextMenuDelegate | undefined;
			using services = createTestMenuToolbarServices(menus, { showContextMenu: menu => { popup = menu; } });
			const id = MenuId.for('test.toolbar.pendingChange');
			const when = ContextKeyExpr.has('fixture.visible');
			contexts.setContext('fixture.visible', true);
			using entries = MenuRegistry.appendMenuItems([
				{ id, item: { command: { id: 'primary', title: 'Primary' }, group: 'navigation', when } },
				{ id, item: { command: { id: 'secondary', title: 'Secondary' }, when } },
			]);
			using toolbar = services.createInstance(MenuWorkbenchToolBar, dom.window.document.body, id, undefined);
			const seen: number[] = [];
			using listener = toolbar.onDidChangeMenuItems(() => seen.push(toolbar.getItemsLength()));
			toolbar.getOverflowAnchor()!.click();
			assert.equal(toolbar.isDropdownVisible, true);
			contexts.setContext('fixture.visible', false);
			toolbar.refresh();
			assert.equal(toolbar.element.hidden, false);
			assert.equal(toolbar.getItemsLength(), 2);
			assert.deepEqual(seen, []);
			popup!.onHide?.(true);
			await Promise.resolve();
			assert.deepEqual(seen, [0]);
			assert.equal(toolbar.element.hidden, true);
			assert.equal(toolbar.isEmpty(), true);
		} finally { dom.window.close(); }
	});

	test('keyboard and pointer menus configure shortcuts and persist visibility only for the source menu', async () => {
		const dom = new JSDOM('<body></body>', { url: 'https://example.test/' });
		try {
			using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'toolbar', flushInterval: 0 });
			using contexts = new ContextKeyService();
			using scope = new InstantiationService();
			using commands = new CommandService(scope);
			const menus = new MenuService(commands, contexts, storage);
			const queries: unknown[] = [];
			using command = CommandsRegistry.register('workbench.action.openKeyboardShortcuts', (_accessor, query) => { queries.push(query); });
			let popup: IContextMenuDelegate | undefined;
			using services = createTestMenuToolbarServices(menus, { showContextMenu: menu => { popup = menu; } });
			const id = MenuId.for('test.toolbar.personalize');
			const child = MenuId.for('test.toolbar.personalize.child');
			const extra = MenuId.for('test.toolbar.personalize.context');
			const item = { command: { id: 'copy', title: 'Copy' }, group: 'navigation' };
			using entries = MenuRegistry.appendMenuItems([
				{ id, item: { ...item, order: 1 } },
				{ id, item: { submenu: child, title: 'Tools', group: 'navigation', order: 2 } },
				{ id: child, item: { command: { id: 'format', title: 'Format' }, isHiddenByDefault: true } },
				{ id: extra, item: { ...item, group: 'navigation' } },
			]);
			using toolbar = services.createInstance(MenuWorkbenchToolBar, dom.window.document.body, id, {
				commandService: commands, configureKeybinding: true, contextMenu: extra,
				hiddenItemStrategy: HiddenItemStrategy.RenderInSecondaryGroup,
				toolbarOptions: { shouldInlineSubmenu: () => true },
			});
			const open = () => {
				const button = toolbar.getItemElement(0)!.querySelector('button')!;
				const event = new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 31 });
				button.dispatchEvent(event);
				assert.equal(event.defaultPrevented, true);
				return popup!.getActions();
			};
			assert.equal(toolbar.hasPrimaryAction('copy'), true);
			assert.equal(toolbar.hasPrimaryAction('format'), false);
			const button = toolbar.getItemElement(0)!.querySelector('button')!;
			button.focus();
			button.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
			assert.equal(popup!.getAnchor(), button);
			assert.equal(popup!.autoSelectItem, true);
			assert.equal(popup!.getActions()[0].id, 'copy');
			await popup!.getActions().find(item => item.id === 'configureKeybinding/copy')!.run();
			assert.deepEqual(queries, ['@command:copy']);
			assert.equal(open().some(action => action.id === 'resetThisMenu'), false);
			open().find(action => action.label === 'Format')!.run();
			assert.equal(toolbar.hasPrimaryAction('format'), true);
			open().find(action => action.label === 'Hide Copy')!.run();
			assert.equal(toolbar.hasPrimaryAction('copy'), false);
			toolbar.getOverflowAnchor()!.click();
			assert.deepEqual(popup!.getActions().map(action => action.id), ['copy']);
			popup!.onHide?.(true);
			const restored = new MenuService(commands, contexts, storage);
			const hidden = (menu: MenuId) => (restored.getMenuActions(menu)[0][1][0] as MenuItemAction).hideActions!.isHidden;
			assert.equal(hidden(id), true);
			assert.equal(hidden(extra), false);
			assert.equal(hidden(child), false);
			open().find(action => action.id === 'resetThisMenu')!.run();
			assert.equal(hidden(id), false);
			assert.equal(hidden(child), true);
			assert.equal(toolbar.hasPrimaryAction('copy'), true);
			assert.equal(toolbar.hasPrimaryAction('format'), false);
		} finally { dom.window.close(); }
	});

	test('Ignore protects the last optional item until an always-shown control is present', () => {
		const dom = new JSDOM('<body></body>');
		try {
			using contexts = new ContextKeyService();
			using scope = new InstantiationService();
			using commands = new CommandService(scope);
			const menus = new MenuService(commands, contexts);
			let popup: IContextMenuDelegate | undefined;
			using services = createTestMenuToolbarServices(menus, { showContextMenu: menu => { popup = menu; } });
			const id = MenuId.for('test.toolbar.ignore');
			using item = MenuRegistry.appendMenuItem(id, { command: { id: 'one', title: 'One' }, group: 'navigation', order: 1 });
			using toolbar = services.createInstance(MenuWorkbenchToolBar, dom.window.document.body, id, {
				alwaysShownItems: ['pinned'], hiddenItemStrategy: HiddenItemStrategy.Ignore,
			});
			const menu = () => {
				toolbar.element.querySelector('button')!.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true }));
				return popup!.getActions();
			};
			assert.equal(menu().find(item => item.label === 'One')!.enabled, false);
			using pinned = MenuRegistry.appendMenuItem(id, { command: { id: 'pinned', title: 'Pinned' }, isHiddenByDefault: true, group: 'navigation', order: 2 });
			assert.equal(menu().find(item => item.label === 'One')!.enabled, true);
			menu().find(item => item.label === 'One')!.run();
			assert.equal(toolbar.getItemsLength(), 1);
			assert.equal(toolbar.getItemAction(0)?.id, 'pinned');
			assert.equal(menu().some(item => item.label.includes('Pinned')), false);
			menu().find(item => item.label === 'One')!.run();
			assert.equal(toolbar.getItemsLength(), 2);
		} finally { dom.window.close(); }
	});

	test('an explicit refresh flushes pending menu changes once, including structural edits', () => {
		const dom = new JSDOM('<body></body>');
		try {
			using contexts = new ContextKeyService();
			using scope = new InstantiationService();
			using commands = new CommandService(scope);
			const menus = new MenuService(commands, contexts);
			using services = createTestMenuToolbarServices(menus, { showContextMenu() { } });
			const id = MenuId.for('test.toolbar.debounce');
			using toolbar = services.createInstance(MenuWorkbenchToolBar, dom.window.document.body, id, { eventDebounceDelay: 1000 });
			const seen: number[] = [];
			using listener = toolbar.onDidChangeMenuItems(() => seen.push(toolbar.getItemsLength()));
			using first = MenuRegistry.appendMenuItem(id, { command: { id: 'a', title: 'A' }, group: 'navigation' });
			using second = MenuRegistry.appendMenuItem(id, { command: { id: 'b', title: 'B' }, group: 'navigation' });
			assert.equal(toolbar.isEmpty(), true);
			assert.deepEqual(seen, []);
			toolbar.refresh();
			assert.equal(toolbar.isEmpty(), false);
			toolbar.refresh();
			assert.deepEqual(seen, [2]);
		} finally { dom.window.close(); }
	});

	test('only reports registered commands when the host provides a telemetry source', async () => {
		const dom = new JSDOM('<body></body>');
		try {
			const events: unknown[] = [];
			const telemetryService = new NullTelemetryServiceShape();
			telemetryService.publicLog2 = (name, data) => { events.push([name, data]); };
			using command = CommandsRegistry.register('toolbar.test.run', () => undefined);
			const actions = [testAction('toolbar.test.run'), testAction('instance/filename')];
			const provider = { showContextMenu() { } };
			using plain = new WorkbenchToolBar(dom.window.document.body, provider, { telemetryService });
			using tracked = new WorkbenchToolBar(dom.window.document.body, provider, { telemetryService, telemetrySource: 'toolbarTest' });
			plain.setActions(actions);
			tracked.setActions(actions);
			await plain.actionRunner.run(actions[0]);
			await tracked.actionRunner.run(actions[1]);
			assert.deepEqual(events, []);
			await tracked.actionRunner.run(actions[0]);
			assert.deepEqual(events, [['workbenchActionExecuted', { id: 'toolbar.test.run', from: 'toolbarTest' }]]);
		} finally { dom.window.close(); }
	});

	test('manual toolbars reapply visibility and preserve the host menu, while NoHide ignores preferences', () => {
		const dom = new JSDOM('<body></body>');
		try {
			using contexts = new ContextKeyService();
			using scope = new InstantiationService();
			using commands = new CommandService(scope);
			const menus = new MenuService(commands, contexts);
			const id = MenuId.for('test.toolbar.manual');
			using item = MenuRegistry.appendMenuItem(id, { command: { id: 'run', title: 'Run' } });
			const primary = menus.getMenuActions(id)[0][1];
			let popup: IContextMenuDelegate | undefined;
			const provider = { showContextMenu: (menu: IContextMenuDelegate) => { popup = menu; } };
			using toolbar = new WorkbenchToolBar(dom.window.document.body, provider, {
				hiddenItemStrategy: HiddenItemStrategy.RenderInSecondaryGroup,
				getContextMenuActions: () => [testAction('host')],
			});
			const open = () => {
				toolbar.element.querySelector('button')!.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true }));
				return popup!.getActions();
			};
			toolbar.setActions(primary);
			assert.equal(toolbar.getItemAction(0)?.id, 'run');
			assert.equal(open().at(-1)?.id, 'host');
			open().find(action => action.label === 'Hide Run')!.run();
			assert.equal(toolbar.hasPrimaryAction('run'), false);
			assert.ok(toolbar.getOverflowAnchor());
			assert.equal(toolbar.getActionAnchor('run'), toolbar.getOverflowAnchor());
			using plain = new WorkbenchToolBar(dom.window.document.body, provider, { hiddenItemStrategy: HiddenItemStrategy.NoHide });
			plain.setActions(primary);
			assert.equal(plain.getItemAction(0)?.id, 'run');
			open().find(action => action.id === 'resetThisMenu')!.run();
			assert.equal(toolbar.getItemAction(0)?.id, 'run');
			assert.equal(toolbar.hasOverflow(), false);
		} finally { dom.window.close(); }
	});

	test('the item cap preserves exempt buttons, menu order and fixed trailing controls', () => {
		const dom = new JSDOM('<body></body>');
		try {
			let popup: IContextMenuDelegate | undefined;
			using toolbar = new WorkbenchToolBar(dom.window.document.body, { showContextMenu: menu => { popup = menu; } }, {
				overflowBehavior: { maxItems: 2, exempted: ['keep'] },
			});
			toolbar.setActions([testAction('a'), testAction('b'), new Separator(), testAction('c'), testAction('keep')],
				[testAction('secondary')], [testAction('pinned')]);
			assert.deepEqual(Array.from({ length: toolbar.getItemsLength() }, (_, index) => toolbar.getItemAction(index)?.id),
				['a', Separator.ID, 'keep', 'ash.toolbar.moreActions', 'pinned']);
			toolbar.getOverflowAnchor()!.click();
			assert.deepEqual(popup!.getActions().map(item => item.id), ['b', Separator.ID, 'c', Separator.ID, 'secondary']);
			popup!.onHide?.(true);
		} finally { dom.window.close(); }
	});
});
