import { createTestMenuToolbarServices } from './testMenuToolbarServices.js';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../test/unit/browser/context.js';
import { ModifierKeyEmitter } from '../../../../base/browser/dom.js';
import type { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { promiseWithResolvers } from '../../../../base/common/async.js';
import { Separator } from '../../../../base/common/actions.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ContextKeyExpr } from '../../../contextkey/common/contextkey.js';
import { ContextKeyService } from '../../../contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { CommandService } from '../../../../workbench/services/commands/common/commandService.js';
import { CommandsRegistry, ICommandService } from '../../../commands/common/commands.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../storage/common/storage.js';
import { MenuId, MenuRegistry, SubmenuItemAction } from '../../common/actions.js';
import { MenuService } from '../../common/menuService.js';
import { createActionViewItem, DropdownWithDefaultActionViewItem, SubmenuEntryActionViewItem } from '../../browser/menuEntryActionViewItem.js';
import { MenuWorkbenchToolBar } from '../../browser/toolbar.js';

suite('Menu default split actions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('menu toolbar uses the default menu entry and retains its submenu until dismissal', async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		try {
			using resources = new DisposableStore();
			const services = resources.add(new InstantiationService());
			const keys = resources.add(new ContextKeyService());
			const enabled = keys.createKey<boolean>('defaultEnabled', true);
			const commands = resources.add(new CommandService(services));
			const menus = new MenuService(commands, keys);
			const titleMenu = MenuId.for('test.defaultSplit.title');
			const newMenu = MenuId.for('test.defaultSplit.new');
			const runs: string[] = [];
			for (const id of ['new', 'alternate', 'other']) {
				resources.add(CommandsRegistry.register(`test.defaultSplit.${id}`, () => { runs.push(id); }));
			}
			resources.add(MenuRegistry.appendMenuItem(titleMenu, {
				title: 'New', submenu: newMenu, isSplitButton: true, group: 'navigation',
			}));
			resources.add(MenuRegistry.appendMenuItem(newMenu, {
				command: { id: 'test.defaultSplit.new', title: 'New', precondition: ContextKeyExpr.has('defaultEnabled') },
				alt: { id: 'test.defaultSplit.alternate', title: 'Alternative' },
				group: '1_new',
			}));
			resources.add(MenuRegistry.appendMenuItem(newMenu, {
				command: { id: 'test.defaultSplit.other', title: 'Other' }, group: '2_other',
			}));
			const action = menus.getMenuActions(titleMenu)[0]![1][0]!;
			let shown: IContextMenuDelegate | undefined;
			const provider = { showContextMenu(delegate: IContextMenuDelegate) { shown = delegate; } };
			using item = createActionViewItem(action, provider)!;
			assert.ok(item instanceof DropdownWithDefaultActionViewItem);
			const container = dom.window.document.createElement('div');
			dom.window.document.body.append(container);
			item.render(container);
			const main = container.querySelector<HTMLButtonElement>('.ash-split-action-primary.ash-menu-entry button')!;
			assert.ok(main);
			main.click();
			assert.deepEqual(runs, ['new']);
			dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
			assert.equal(main.textContent, 'Alternative');
			main.click();
			assert.deepEqual(runs, ['new', 'alternate']);
			dom.window.dispatchEvent(new dom.window.KeyboardEvent('keyup', { key: 'Alt' }));
			assert.equal(main.textContent, 'New');

			using toolbarServices = createTestMenuToolbarServices(menus, provider);
			using toolbar = toolbarServices.createInstance(MenuWorkbenchToolBar, dom.window.document.body, titleMenu, undefined);
			const dropdown = toolbar.element.querySelector<HTMLButtonElement>('.ash-split-action-dropdown button')!;
			dropdown.focus();
			dropdown.click();
			assert.equal(dropdown.getAttribute('aria-expanded'), 'true');
			assert.deepEqual(shown!.getActions().map(action => action.label), ['New', '', 'Other']);
			enabled.set(false);
			assert.equal(dropdown.isConnected, true);
			assert.equal(shown!.cancellationToken?.isCancellationRequested, false);
			shown!.onHide?.(true);
			await Promise.resolve();
			const disabled = toolbar.element.querySelector<HTMLButtonElement>('.ash-split-action-primary button')!;
			const refreshed = toolbar.element.querySelector<HTMLButtonElement>('.ash-split-action-dropdown button')!;
			assert.equal(disabled.disabled, true);
			assert.equal(refreshed.disabled, false);
			assert.equal(refreshed.tabIndex, 0);
			assert.equal(dom.window.document.activeElement, refreshed);
			refreshed.click();
			const cancellation = shown!.cancellationToken!;
			toolbar.dispose();
			assert.equal(cancellation.isCancellationRequested, true);
		} finally {
			ModifierKeyEmitter.disposeInstance(dom.window as unknown as Window);
			dom.window.close();
		}
	});

	for (const restricted of [false, true]) {
		test(`remembers a split command before completion and restores it after rebuilding (restricted: ${restricted})`, async () => {
			const dom = new JSDOM('<!doctype html><body></body>');
			const pending = promiseWithResolvers<void>();
			try {
				using services = new InstantiationService();
				using keys = new ContextKeyService();
				using storage = new InMemoryStorageService();
				using commands = new CommandService(services);
				const menus = new MenuService(commands, keys, storage);
				let shown: IContextMenuDelegate;
				using host = createTestMenuToolbarServices(menus, { showContextMenu(delegate) { shown = delegate; } });
				host.registerInstance(IStorageService, storage);
				host.registerInstance(ICommandService, commands);
				const root = MenuId.for('test.remember.toolbar');
				const submenu = MenuId.for('test.remember.split');
				const key = submenu.id + '_lastActionId';
				const ids = ['test.remember.first', 'test.remember.second', 'test.remember.settings'];
				const runs: unknown[] = [];
				using registrations = new DisposableStore();
				for (const [index, id] of ids.entries()) {
					registrations.add(CommandsRegistry.register(id, (_accessor, context) => {
						runs.push([id, context]);
						return index === 1 ? pending.promise : undefined;
					}));
					registrations.add(MenuRegistry.appendMenuItem(submenu, {
						command: { id, title: id, toggled: ContextKeyExpr.equals('checked', id) }, group: String(index),
					}));
				}
				keys.setContext('checked', ids[1]);
				storage.store(key, 'test.remember.removed', StorageScope.WORKSPACE, StorageTarget.MACHINE);
				using placement = MenuRegistry.appendMenuItem(root, {
					title: 'Run', submenu, group: 'navigation',
					isSplitButton: { togglePrimaryAction: true, primaryActionIds: restricted ? ids.slice(0, 2) : undefined, excludePrimaryActionFromDropdown: true },
				});
				const context = { row: 42 };
				const create = () => host.createInstance(MenuWorkbenchToolBar, dom.window.document.body, root, {
					actionContext: context, menuOptions: { shouldForwardArgs: true },
				});
				using toolbar = create();
				const primary = () => dom.window.document.querySelector<HTMLButtonElement>('.ash-split-action-primary button')!;
				const open = () => {
					dom.window.document.querySelector<HTMLButtonElement>('.ash-split-action-dropdown button')!.click();
					return shown;
				};
				assert.equal(primary().textContent, ids[0]);
				const menu = open();
				const choices = menu.getActions();
				assert.deepEqual(choices.map(action => action.id), [ids[1], Separator.ID, ids[2]]);
				const run = menu.actionRunner!.run(choices[0], menu.getActionsContext?.());
				assert.equal(primary().textContent, ids[1]);
				assert.equal(primary().closest('.ash-split-action')!.classList.contains('checked'), true);
				assert.equal(storage.get(key, StorageScope.WORKSPACE), ids[1]);
				assert.deepEqual(storage.keys(StorageScope.WORKSPACE, StorageTarget.MACHINE), [key]);
				menu.onHide?.(false);
				toolbar.dispose();
				using restored = create();
				assert.equal(primary().textContent, ids[1]);
				const next = open();
				assert.deepEqual(next.getActions().map(action => action.id), [ids[0], Separator.ID, ids[2]]);
				next.onHide?.(true);
				primary().click();
				pending.resolve();
				await run;
				assert.deepEqual(runs, [[ids[1], context], [ids[1], context]]);
				await commands.executeCommand(ids[2]);
				assert.equal(primary().textContent, ids[1]);
				primary().focus();
				await commands.executeCommand(ids[0]);
				assert.equal(primary().textContent, restricted ? ids[0] : ids[1]);
				assert.equal(dom.window.document.activeElement, primary());
			} finally {
				pending.resolve();
				dom.window.close();
			}
		});
	}

	test('empty split submenus retain a menu trigger without inventing a command', () => {
		using item = createActionViewItem(new SubmenuItemAction({
			title: 'Empty', submenu: MenuId.for('test.defaultSplit.empty'), isSplitButton: true,
		}, undefined, []), { showContextMenu() { } })!;
		assert.ok(item instanceof SubmenuEntryActionViewItem);
	});
});

suite('Rendered menu default split actions', () => {
	const browser = useBrowserTests();

	test('grouped indicators keep the header aligned when the menu itself sets the layout', async () => {
		const { page } = browser;
		await page.goto('/button.html?grouped');
		await page.locator('#default-toolbar .ash-split-action-dropdown button').click();
		const menu = page.getByRole('menu');
		await menu.evaluate(element => element.style.setProperty('--ash-menu-trailing-layout', 'grouped'));
		const header = (await menu.locator('.ash-menu-header span').first().boundingBox())!;
		const first = menu.getByRole('menuitem', { name: 'New Chat', exact: true });
		const icon = (await first.locator('.ash-menu-leading-slot').boundingBox())!;
		const label = (await first.locator('.ash-button-label').boundingBox())!;
		expect(label.x - icon.x - icon.width).toBeCloseTo(8);
		expect(header.x).toBeCloseTo(label.x);
	});

	test('a toolbar selection reflects the checked action, skips disabled options and restores focus', async () => {
		const { page } = browser;
		await page.goto('/button.html?selection');
		const trigger = page.getByRole('combobox', { name: 'File Tree Position' });
		await expect(trigger).toHaveText('Right');
		await trigger.press('ArrowDown');
		await expect(page.getByRole('option', { name: 'Right' })).toHaveAttribute('aria-selected', 'true');
		await expect(page.getByRole('option', { name: 'Bottom' })).toHaveAttribute('aria-disabled', 'true');
		await expect(page.locator('.ash-select-box-option-separator-before')).toHaveText('Right');
		await page.keyboard.press('ArrowUp');
		await page.keyboard.press('Enter');
		await expect(page.locator('output')).toHaveText('Left');
		await expect(trigger).toHaveText('Left');
		await expect(trigger).toBeFocused();
		await trigger.click();
		await page.getByRole('option', { name: 'Right' }).click();
		await expect(page.locator('output')).toHaveText('Right');
		await expect(trigger).toHaveText('Right');
		await expect(page.getByRole('listbox')).toHaveCount(0);
	});

	for (const theme of ['light', 'dark', 'hcDark', 'hcLight']) {
		test(`shares toolbar geometry and keyboard navigation in ${theme}`, async () => {
			const { page } = browser;
			await page.goto('/button.html');
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.evaluate(theme => window.ashButtonIntegration.theme(theme), theme);
			const root = page.locator('#default-toolbar .ash-dropdown-with-default-action-view-item');
			const main = root.locator('.ash-split-action-primary button');
			const dropdown = root.locator('.ash-split-action-dropdown button');
			const geometry = await root.evaluate(root => {
				const [main, dropdown] = [...root.querySelectorAll('button')];
				const left = main!.getBoundingClientRect();
				const right = dropdown!.getBoundingClientRect();
				const icon = main!.querySelector('.ash-icon')!.getBoundingClientRect();
				return {
					height: left.height, mainWidth: left.width, dropdownHeight: right.height,
					dropdownWidth: right.width, gap: right.left - left.right,
					iconWidth: icon.width, iconHeight: icon.height,
					iconOffsetX: icon.left + icon.width / 2 - left.left - left.width / 2,
					iconOffsetY: icon.top + icon.height / 2 - left.top - left.height / 2,
					mainInnerRadius: getComputedStyle(main!).borderTopRightRadius,
					dropdownInnerRadius: getComputedStyle(dropdown!).borderTopLeftRadius,
				};
			});
			assert.deepEqual(geometry, {
				height: 22, mainWidth: 22, dropdownHeight: 22, dropdownWidth: 16, gap: 0,
				iconWidth: 16, iconHeight: 16, iconOffsetX: 0, iconOffsetY: 0,
				mainInnerRadius: '0px', dropdownInnerRadius: '0px',
			});
			await expect(main).toHaveAttribute('aria-label', 'New Chat');
			await expect(dropdown).toHaveAttribute('aria-label', 'New Chat');
			await main.focus();
			await main.press('Enter');
			await expect(page.locator('output')).toHaveText('new');
			await main.press('ArrowRight');
			await expect(dropdown).toBeFocused();
			await expect(main).toHaveAttribute('tabindex', '-1');
			await expect(dropdown).toHaveAttribute('tabindex', '0');
			await dropdown.press('ArrowDown');
			await expect(dropdown).toHaveAttribute('aria-expanded', 'true');
			const headers = page.locator('.ash-menu-header');
			await expect(headers).toHaveText(['Create', 'Additional commands']);
			await expect(headers.first()).toBeVisible();
			const first = page.getByRole('menuitem', { name: 'New Chat', exact: true });
			const other = page.getByRole('menuitem', { name: 'Other action', exact: true });
			const titleLeft = await headers.first().locator('span').evaluate(node => node.getBoundingClientRect().left);
			const labelLeft = await first.locator('.ash-button-label').evaluate(node => node.getBoundingClientRect().left);
			assert.ok(Math.abs(titleLeft - labelLeft) < 1, `Header starts at ${titleLeft}, command at ${labelLeft}`);
			await expect(first).toHaveAccessibleDescription('Create');
			await expect(first).toBeFocused();
			await first.press('ArrowDown');
			await expect(other).toBeFocused();
			await expect(other).toHaveAccessibleDescription('Additional commands');
			await page.keyboard.press('Escape');
			await expect(dropdown).toBeFocused();
			await expect(dropdown).toHaveAttribute('aria-expanded', 'false');
			await dropdown.press('ArrowLeft');
			await expect(main).toBeFocused();
			await dropdown.click();
			await page.getByRole('menuitem', { name: 'Other action', exact: true }).click();
			await expect(page.locator('output')).toHaveText('other');
		});
	}

	test('retains translated command and submenu labels', async () => {
		const { page } = browser;
		await page.goto('/button.html?locale=zh-CN');
		const root = page.locator('#default-toolbar .ash-dropdown-with-default-action-view-item');
		await expect(root.getByRole('button', { name: '新建聊天', exact: true })).toHaveCount(2);
		await root.locator('.ash-split-action-dropdown button').click();
		await expect(page.getByRole('menuitem', { name: '新建聊天', exact: true })).toBeVisible();
	});
});
