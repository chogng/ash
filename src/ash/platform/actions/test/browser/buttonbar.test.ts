import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../test/unit/browser/context.js';
import type { IContextMenuDelegate } from '../../../../base/browser/contextmenu.js';
import { ButtonBar, ButtonBarAlignment, ButtonWithDropdown } from '../../../../base/browser/ui/button/button.js';
import { Action, SubmenuAction } from '../../../../base/common/actions.js';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { observableValue } from '../../../../base/common/observable.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CommandsRegistry } from '../../../commands/common/commands.js';
import { ContextKeyService } from '../../../contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../contextkey/common/contextkey.js';
import { NullTelemetryServiceShape } from '../../../telemetry/common/telemetryUtils.js';
import { MenuWorkbenchButtonBar, WorkbenchButtonBar } from '../../browser/buttonbar.js';
import { MenuId, MenuRegistry } from '../../common/actions.js';
import { MenuService } from '../../common/menuService.js';
import { createTestMenuToolbarServices } from './testMenuToolbarServices.js';

suite('Rendered action presentations', () => {
	const browser = useBrowserTests();

	test('spinners replace the icon without shifting labelled or icon-only buttons', async () => {
		const { page } = browser;
		await page.goto('/button.html?menuStyles');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		for (const index of [0, 1]) {
			const idle = page.locator('#idle-bar button').nth(index);
			const busy = page.locator('#progress-bar button').nth(index);
			// Rotation changes the spinner's painted bounds without changing its layout box.
			const slot = (element: HTMLElement) => [element.offsetLeft, element.offsetWidth, element.offsetHeight];
			const icon = await idle.locator('.ash-icon-label-icon').evaluate(slot);
			const spinner = await busy.locator('.ash-loading-spinner').evaluate(slot);
			expect(spinner).toEqual(icon);
			expect((await busy.boundingBox())!.width).toBeCloseTo((await idle.boundingBox())!.width);
		}
	});

	test('text entries show the shortcut and checked split buttons paint a single background', async () => {
		const { page } = browser;
		await page.goto('/button.html?menuStyles');
		const text = page.locator('.ash-menu-entry.text-only');
		await expect(text).toHaveText('Accept (⏎)');
		await expect(text.locator('.ash-icon-label-icon')).toBeHidden();
		expect(await text.locator('.ash-button-label').evaluate(label => getComputedStyle(label, '::after').content)).toBe('", "');
		const split = page.locator('#default-toolbar .ash-split-action.checked');
		await split.evaluate(element => element.style.setProperty('--ash-actionBar-toggledBackground', 'rgb(20, 40, 60)'));
		await expect(split).toHaveCSS('background-color', 'rgb(20, 40, 60)');
		await expect(split.locator('.ash-split-action-primary button')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	});
});

suite('Button bars', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function fixture() {
		const { window } = new JSDOM('<body><main></main></body>');
		const host = window.document.querySelector('main')!;
		const contexts = new ContextKeyService();
		const calls: unknown[][] = [];
		const menus = new MenuService({
			_serviceBrand: undefined, onWillExecuteCommand: Event.None, onDidExecuteCommand: Event.None,
			async executeCommand<T>(id: string, ...args: unknown[]) {
				calls.push([id, ...args]);
				return undefined as T;
			},
		}, contexts);
		let menu: IContextMenuDelegate | undefined;
		const services = createTestMenuToolbarServices(menus, { showContextMenu(delegate) { menu = delegate; } });
		return {
			host, services, contexts, calls, menu: () => menu!,
			press: (key: string) => window.document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true })),
			[Symbol.dispose]() { services.dispose(); contexts.dispose(); window.close(); },
		};
	}

	test('moves across enabled buttons, respects split-button focus and releases children', () => {
		using f = fixture();
		using bar = new ButtonBar(f.host);
		const first = bar.addButton({ label: 'Start' });
		const unavailable = bar.addButtonWithDescription({ label: 'Unavailable', description: 'Offline', enabled: false });
		assert.ok(unavailable.element.textContent?.includes('Offline'));
		const split = bar.addButtonWithDropdown({ label: 'Save', actions: [], contextMenuProvider: { showContextMenu() { } } });
		assert.ok(bar.focus());
		f.press('ArrowRight');
		assert.ok(split.primaryButton.hasFocus());
		f.press('ArrowRight');
		assert.ok(split.dropdownButton.hasFocus());
		f.press('ArrowRight');
		assert.ok(first.hasFocus());
		bar.clear();
		assert.equal(f.host.childElementCount, 0);
		assert.equal(bar.focus(), false);
	});

	test('keeps a live label and a spinner on the primary half, with distinct split and overflow commands', () => {
		using f = fixture();
		const label = observableValue<string | undefined>('label', undefined);
		using save = new Action('save', 'Save');
		save.icon = Lxicon.addLarge;
		using copy = new Action('copy', 'Save a copy');
		using close = new Action('close', 'Close');
		const target = {};
		using bar = f.services.createInstance(WorkbenchButtonBar, f.host, {
			actionContext: target,
			telemetryService: new NullTelemetryServiceShape(), telemetrySource: 'buttonBarTest',
			buttonConfigProvider: () => ({ customLabelObs: label, showIcon: true, showSpinner: true }),
		});
		bar.update([new SubmenuAction('file', 'File', [save, copy])], [close]);
		const [split, more] = bar.buttons;
		assert.ok(split instanceof ButtonWithDropdown);
		label.set('Saving');
		assert.equal(split.label, 'Saving');
		assert.ok(split.primaryButton.element.firstElementChild?.classList.contains('ash-loading-spinner'));
		assert.equal(split.primaryButton.element.querySelector('.ash-icon'), null);
		save.enabled = false;
		assert.equal(split.enabled, false);
		assert.equal(split.dropdownButton.enabled, true);
		split.dropdownButton.element.click();
		assert.deepEqual(f.menu().getActions(), [copy]);
		assert.equal(f.menu().skipTelemetry, true);
		assert.equal(f.menu().getActionsContext?.(), target);
		f.menu().onHide?.(false);
		more.element.click();
		assert.deepEqual(f.menu().getActions(), [close]);
		assert.equal(f.menu().skipTelemetry, true);
		assert.equal(f.menu().getActionsContext?.(), target);
	});

	test('runs once while pending and respects changes to availability', async () => {
		using f = fixture();
		const done = new DeferredPromise<void>();
		let runs = 0;
		using action = new Action('test.submit', 'Submit', '', true, () => { runs++; return done.p; });
		using bar = f.services.createInstance(WorkbenchButtonBar, f.host, { disableWhileRunning: true });
		bar.update([action]);
		const button = bar.buttons[0];
		const ran = new Promise<void>(resolve => Event.once(bar.onDidRun)(() => resolve()));
		button.element.click();
		button.element.click();
		assert.equal(runs, 1);
		assert.ok(button.busy);
		bar.update([action]);
		const replacement = bar.buttons[0];
		assert.ok(replacement.busy);
		replacement.element.click();
		assert.equal(runs, 1);
		action.enabled = false;
		await done.complete();
		await ran;
		assert.equal(replacement.busy, false);
		assert.equal(replacement.enabled, false);
	});

	test('synchronizes scoped menu actions, focus, labels and command arguments', () => {
		using f = fixture();
		using scope = f.contexts.createScoped(f.host);
		const menu = MenuId.for('test.buttonbar.scoped');
		using bar = f.services.createInstance(MenuWorkbenchButtonBar, f.host, menu, {
			contextKeyService: scope, menuOptions: { arg: 'target' }, alignment: ButtonBarAlignment.Vertical,
		});
		using items = MenuRegistry.appendMenuItems(['Save', 'Cancel'].map(title => ({
			id: menu, item: {
				command: { id: 'test.' + title, title }, group: 'navigation',
				order: title === 'Save' ? 1 : 2, when: ContextKeyExpr.has('canSave')
			},
		})));
		assert.equal(bar.buttons.length, 0);
		scope.setContext('canSave', true);
		assert.ok(bar.buttons[0].element.classList.contains('ash-button-primary'));
		assert.ok(bar.buttons[1].element.classList.contains('ash-button-secondary'));
		assert.ok(bar.focus());
		f.press('ArrowDown');
		assert.equal(f.host.ownerDocument.activeElement, bar.buttons[1].element);
		bar.buttons[0].element.click();
		assert.deepEqual(f.calls, [['test.Save', 'target']]);
		scope.setContext('canSave', false);
		assert.equal(f.host.childElementCount, 0);
		assert.throws(() => bar.update(), /MenuId/);
	});

	test('records only registered commands before an action disposes the bar', () => {
		using f = fixture();
		const events: unknown[] = [];
		const telemetryService = new NullTelemetryServiceShape();
		telemetryService.publicLog2 = (name, data) => { events.push([name, data]); };
		using command = CommandsRegistry.register('test.buttonbar.run', () => undefined);
		using bar = f.services.createInstance(WorkbenchButtonBar, f.host, { telemetryService, telemetrySource: 'test' });
		using local = new Action('private/resource', 'Local');
		using run = new Action('test.buttonbar.run', 'Run', '', true, () => bar.dispose());
		bar.update([local, run]);
		bar.buttons[0].element.click();
		bar.buttons[1].element.click();
		assert.deepEqual(events, [['workbenchActionExecuted', { id: 'test.buttonbar.run', from: 'test' }]]);
	});
});
